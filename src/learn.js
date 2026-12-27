// Apprentissage à partir de vrais exports du Dolby Atmos Renderer.
//
// 5.1 : Dolby documente les valeurs des trims (−3 dB par défaut), leur application
// par source selon sa position et leur combinaison par un maximum, mais pas la courbe
// entre l'avant et les côtés. On rend le titre avec chaque loi candidate et on garde
// celle dont les niveaux, canal par canal, suivent le mieux le re-render 5.1.
// Binaural : on ajuste un niveau par mode (Off, Near, Mid, Far) sur le re-render BIN.
import { parseWav, decode } from './wav.js';
import { buildScene } from './adm.js';
import { Voice, trimOf } from './analyze.js';
import { Binaural } from './binaural.js';
import { gains51, trimDb, LAWS } from './panner.js';
import { kCoefs, toLufs } from './loudness.js';

const HOP = 0.4;
const W51 = [1, 1, 1, 1.41, 1.41];

// Énergies pondérées K par fenêtre de 400 ms : une par bus, plus les produits croisés demandés.
class Energy {
  constructor(fs, buses, pairs = null) {
    [this.a, this.b] = kCoefs(fs);
    this.pairs = pairs ?? buses.map((_, i) => [i, i]);
    this.buses = buses;
    this.z = buses.map(() => new Float64Array(4));
    this.y = buses.map((b) => new Float64Array(b.length));
    this.hop = Math.round(fs * HOP);
    this.fill = 0;
    this.sum = new Float64Array(this.pairs.length);
    this.rows = [];
  }
  push(len) {
    const [b0, b1, b2, a1, a2] = this.a, [, , , c1, c2] = this.b;
    this.buses.forEach((x, c) => {
      const y = this.y[c];
      let [p, q, r, s] = this.z[c];
      for (let i = 0; i < len; i++) {
        const v = x[i], u = b0 * v + p;
        p = b1 * v - a1 * u + q; q = b2 * v - a2 * u;
        const w = u + r;
        r = -2 * u - c1 * w + s; s = u - c2 * w;
        y[i] = w;
      }
      this.z[c].set([p, q, r, s]);
    });
    for (let o = 0; o < len;) {
      const n = Math.min(len - o, this.hop - this.fill);
      this.pairs.forEach(([i, j], k) => {
        const p = this.y[i], q = this.y[j];
        let e = 0;
        for (let t = o; t < o + n; t++) e += p[t] * q[t];
        this.sum[k] += e;
      });
      o += n; this.fill += n;
      if (this.fill === this.hop) { this.rows.push(this.sum.map((e) => e / this.hop)); this.sum.fill(0); this.fill = 0; }
    }
  }
}

// Une voix rendue sous toutes les lois à la fois : [loi][canal].
class LawVoice extends Voice {
  gains(b) {
    const base = gains51(b, this.mode, null), out = new Float64Array(LAWS.length * 5);
    LAWS.forEach((law, l) => {
      const t = { ...this.trim, law };
      const g = law.out ? gains51(b, this.mode, this.src.trimBypass ? null : t, false, this.src.kind === 'bed') : null;
      const k = g ? 1 : 10 ** ((this.src.trimBypass ? 0 : trimDb(b, t, this.src.kind === 'bed')) / 20);
      for (let c = 0; c < 5; c++) out[l * 5 + c] = (g ?? base)[c] * k * b.gain * (!g && c === 2 && !this.src.trimBypass ? 10 ** ((this.trim?.center ?? 0) / 20) : 1);
    });
    return out;
  }
}

async function* blocks(reader, wav, tracks, B) {
  const { fmt, data, frames } = wav, size = B * 32;
  const pcm = [];
  for (const c of tracks) pcm[c] = new Float32Array(size);
  for (let t = 0; t < frames; t += size) {
    const n = Math.min(size, frames - t);
    const bytes = await reader.read(data.offset + t * fmt.blockAlign, n * fmt.blockAlign);
    if (n < size) for (const c of tracks) pcm[c].fill(0);
    decode(bytes, fmt, n, tracks, pcm);
    for (let o = 0; o < n; o += B) yield { t: t + o, len: Math.min(B, n - o), at: (c) => pcm[c].subarray(o, o + B) };
  }
}

async function referenceRows(reader, layout) {
  const wav = await parseWav(reader), scene = buildScene(wav);
  if (scene.layout !== layout) throw new Error(`Export ${layout} attendu.`);
  const tracks = layout === '2.0' ? [0, 1] : [0, 1, 2, 4, 5], B = 768;
  const bus = tracks.map(() => new Float32Array(B)), e = new Energy(wav.fmt.sampleRate, bus);
  for await (const b of blocks(reader, wav, tracks, B)) { tracks.forEach((c, i) => bus[i].set(b.at(c))); e.push(b.len); }
  return e.rows;
}

export const MODES = ['off', 'near', 'mid', 'far'];
const modeOf = (s) => (s.lfe ? 'lfe' : MODES.includes(s.binaural) ? s.binaural : 'mid');

// Mesures brutes d'un titre ; `five` et `bin` sont les exports du Renderer (l'un ou l'autre peut manquer).
export async function observe(reader, { five = null, bin = null, mode51 = 'auto' }, onProgress = () => {}) {
  const wav = await parseWav(reader), scene = buildScene(wav), fs = scene.sampleRate;
  const mode = mode51 !== 'auto' ? mode51 : scene.meta?.downmix51 ?? 'standard';
  const refs = [five && await referenceRows(five, '5.1'), bin && await referenceRows(bin, '2.0')];
  const src = scene.sources, feet = src.filter((s) => !s.lfe);
  const groups = [...MODES, 'lfe'].filter((m) => src.some((s) => modeOf(s) === m));
  const engines = bin ? groups.map(() => new Binaural(fs)) : [];
  const B = 768 * (fs >= 144000 ? 4 : fs >= 72000 ? 2 : 1);
  const speakers = LAWS.flatMap(() => Array.from({ length: 5 }, () => new Float32Array(B)));
  const lawVoices = five ? feet.map((s) => new LawVoice(s, mode, trimOf(scene), null)) : [];
  const binVoices = bin ? src.map((s) => new Voice(s, null, null, engines[groups.indexOf(modeOf(s))])) : [];
  const ears = groups.flatMap(() => [new Float32Array(B), new Float32Array(B)]);
  const G = groups.length, pairs = [];
  for (let g = 0; g < G; g++) for (let h = g; h < G; h++) pairs.push([2 * g, 2 * h], [2 * g + 1, 2 * h + 1]);
  const e51 = five && new Energy(fs, speakers), eb = bin && new Energy(fs, ears, pairs);
  for await (const b of blocks(reader, wav, [...new Set(src.map((s) => s.track))], B)) {
    if (five) {
      for (const s of speakers) s.fill(0);
      for (const v of lawVoices) v.process(b.at(v.src.track), b.t, B, speakers, null, null);
      e51.push(b.len);
    }
    if (bin) {
      for (const v of binVoices) v.process(b.at(v.src.track), b.t, B, null, null, null);
      engines.forEach((x, g) => x.render().forEach((y, c) => ears[2 * g + c].set(y)));
      eb.push(b.len);
    }
    if (b.t % (B * 64) === 0) onProgress(b.t / scene.frames);
  }
  const auto = !scene.meta?.trim51 || scene.meta.trim51.auto;
  return {
    auto,
    five: five && lawErrors(e51.rows, refs[0]),
    bin: bin && { modes: groups, ref: refs[1].map((r) => r[0] + r[1]), rows: eb.rows.map((r) => { const o = new Float64Array(r.length / 2); for (let i = 0; i < o.length; i++) o[i] = r[2 * i] + r[2 * i + 1]; return o; }) },
  };
}

// Loudness intégrée avec gating, sur des fenêtres de 400 ms jointives.
function integrate(e) {
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const a = e.filter((v) => toLufs(v) > -70);
  if (!a.length) return -Infinity;
  const gate = mean(a) / 10;
  return toLufs(mean(a.filter((v) => v > gate)));
}

function lawErrors(rows, ref) {
  const n = Math.min(rows.length, ref.length), sum = (r, o) => W51.reduce((s, w, c) => s + w * r[o + c], 0);
  const target = integrate(ref.slice(0, n).map((r) => sum(r, 0)));
  return LAWS.map((_, l) => {
    let num = 0, den = 0;
    for (let t = 0; t < n; t++) {
      const total = sum(ref[t], 0);
      if (toLufs(total) < target - 20) continue;
      for (let c = 0; c < 5; c++) {
        const w = (W51[c] * ref[t][c]) / total;
        if (w < 1e-3) continue;
        const d = Math.max(-12, Math.min(12, 10 * Math.log10(Math.max(rows[t][l * 5 + c], 1e-12) / ref[t][c])));
        num += w * d * d; den += w;
      }
    }
    return { num, den, diff: integrate(rows.slice(0, n).map((r) => sum(r, l * 5))) - target };
  });
}

// --- Synthèse sur un ou plusieurs titres -----------------------------------

const rms = (list, l) => Math.sqrt(list.reduce((s, o) => s + o.five[l].num, 0) / list.reduce((s, o) => s + o.five[l].den, 0));
function bestLaw(list) {
  const err = LAWS.map((_, l) => rms(list, l));
  const best = err.indexOf(Math.min(...err));
  return err[0] <= err[best] + 0.02 ? 0 : best; // à égalité, la loi par défaut
}

const model = (o, th) => {
  const G = o.modes.length, a = o.modes.map((m) => 10 ** (th[m] / 20));
  return o.rows.map((r) => { let e = 0, k = 0; for (let g = 0; g < G; g++) for (let h = g; h < G; h++) e += r[k++] * a[g] * a[h] * (g === h ? 1 : 2); return Math.max(e, 1e-12); });
};
// Niveaux par mode, par moindres carrés sur les écarts en dB (Gauss-Newton).
// Une légère attache à la moyenne évite les valeurs folles quand un mode s'entend à peine.
function fitModes(list) {
  const modes = MODES.filter((m) => list.some((o) => o.modes.includes(m))), th = Object.fromEntries([...MODES, 'lfe'].map((m) => [m, 0])), P = modes.length;
  const residual = () => list.flatMap((o) => {
    const n = Math.min(o.rows.length, o.ref.length), gate = integrate(o.ref) - 20, e = model(o, th);
    return Array.from({ length: n }, (_, t) => (toLufs(o.ref[t]) > gate ? 10 * Math.log10(e[t] / o.ref[t]) : 0));
  });
  for (let it = 0; it < 12; it++) {
    const r = residual(), J = modes.map((m) => { th[m] += 0.05; const q = residual(); th[m] -= 0.05; return q.map((v, i) => (v - r[i]) / 0.05); });
    const mean = modes.reduce((s, m) => s + th[m], 0) / P, lam = r.length * 1e-4;
    const A = modes.map((_, i) => [...modes.map((__, j) => J[i].reduce((s, v, k) => s + v * J[j][k], 0) + lam * ((i === j ? 1 : 0) - 1 / P) + (i === j ? 1e-9 : 0)), -J[i].reduce((s, v, k) => s + v * r[k], 0) - lam * (th[modes[i]] - mean)]);
    for (let i = 0; i < P; i++) { // élimination de Gauss-Jordan
      let p = i; for (let k = i; k < P; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
      [A[i], A[p]] = [A[p], A[i]];
      for (let k = 0; k < P; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j <= P; j++) A[k][j] -= f * A[i][j]; }
    }
    let step = 0;
    modes.forEach((m, i) => { const d = Math.max(-6, Math.min(6, A[i][P] / A[i][i])); th[m] = Math.max(-24, Math.min(24, th[m] + d)); step = Math.max(step, Math.abs(d)); });
    if (step < 1e-4) break;
  }
  const mean = modes.reduce((s, m) => s + th[m], 0) / P;
  for (const m of MODES) if (!modes.includes(m)) th[m] = mean; // mode jamais observé : niveau moyen des autres
  return th; // th.lfe reste à 0 : son niveau n'est pas ajusté
}
const binDiff = (o, th) => { const n = Math.min(o.rows.length, o.ref.length); return integrate(model(o, th).slice(0, n)) - integrate(o.ref.slice(0, n)); };
const worst = (list) => (list.length ? Math.max(...list.map(Math.abs)) : null);

// Écart de loudness entre les lois : proche de zéro, le titre n'a pas assez de surrounds
// ou de plafonds pour en désigner une.
const spread = (o) => Math.max(...o.five.map((e) => e.diff)) - Math.min(...o.five.map((e) => e.diff));

// Renvoie le profil et sa précision. Avec deux titres ou plus, chaque titre est
// prédit par un profil appris sans lui : c'est l'écart à attendre sur un titre nouveau.
export function conclude(all) {
  const f = all.filter((o) => o.five), b = all.filter((o) => o.bin).map((o) => o.bin);
  const others = (list, i) => list.filter((_, k) => k !== i);
  const law = f.length ? bestLaw(f) : null, bin = b.length ? fitModes(b) : null;
  return {
    law, bin, titles: all.length,
    five: f.length ? { count: f.length, weak: Math.max(...f.map(spread)) < 0.2, fit: worst(f.map((o) => o.five[law].diff)), rms: rms(f, law), blind: f.length > 1 ? worst(f.map((o, i) => o.five[bestLaw(others(f, i))].diff)) : null } : null,
    binaural: b.length ? { count: b.length, fit: worst(b.map((o) => binDiff(o, bin))), blind: b.length > 1 ? worst(b.map((o, i) => binDiff(o, fitModes(others(b, i))))) : null } : null,
  };
}
