// Rendu binaural par HRTF mesurées (KU100). Approximation ouverte : le moteur
// binaural de Dolby est propriétaire et ses niveaux exacts ne sont pas publiés.
import { FFT } from './fft.js';
import { LAYOUTS, panBlock } from './panner.js';
import { roomToPolar } from './adm.js';
import hrtf from './hrtf-data.js';

const vec = (az, el) => {
  const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180;
  return [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
};

function loadHrirs() {
  const bin = atob(hrtf.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const v = new DataView(bytes.buffer);
  const out = new Float64Array(bytes.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = (v.getInt16(i * 2, true) / 32767) * hrtf.scale;
  return out;
}

const VEC = hrtf.dirs.map(([a, e]) => vec(a, e));
function nearest(az, el) {
  const [x, y, z] = vec(az, el);
  let best = 0, bd = -2;
  for (let i = 0; i < VEC.length; i++) {
    const d = VEC[i][0] * x + VEC[i][1] * y + VEC[i][2] * z;
    if (d > bd) { bd = d; best = i; }
  }
  return best;
}
const LEFT = VEC.length, RIGHT = LEFT + 1; // sorties directes, sans HRTF
const HALF = Math.SQRT1_2;

export class Binaural {
  // `levels` : correction en dB par mode binaural, apprise d'un export du Renderer.
  constructor(fs, levels = null) {
    this.level = (s) => (levels && !s.lfe ? 10 ** ((levels[s.binaural] ?? levels.mid ?? 0) / 20) : 1);
    const r = fs >= 144000 ? 4 : fs >= 72000 ? 2 : 1;
    this.n = 1024 * r;
    this.block = 768 * r;
    this.fft = new FFT(this.n);
    this.buildFilters();
    this.buckets = new Map();
    this.pool = [];
    this.tail = [new Float64Array(this.n - this.block), new Float64Array(this.n - this.block)];
    this.out = [new Float32Array(this.block), new Float32Array(this.block)];
    this.zr = new Float64Array(this.n); this.zi = new Float64Array(this.n);
    this.yr = new Float64Array(this.n); this.yi = new Float64Array(this.n);
    this.speakers = LAYOUTS['7.1.4'].pos.map((p) => nearest(...roomToPolar(...p)));
    this.cross = this.crossEnergy(fs);
  }

  reset() {
    this.buckets.clear();
    for (const t of this.tail) t.fill(0);
  }

  // G = FFT(hG + i·hD) : une seule multiplication complexe donne les deux oreilles.
  buildFilters() {
    const h = loadHrirs(), T = hrtf.taps, M = 1024;
    const f = new FFT(M);
    this.G = [];
    for (let d = 0; d < RIGHT + 1; d++) {
      const re = new Float64Array(M), im = new Float64Array(M);
      if (d === LEFT) re[hrtf.onset] = 1;
      else if (d === RIGHT) im[hrtf.onset] = 1;
      else for (let i = 0; i < T; i++) { re[i] = h[d * 2 * T + i]; im[i] = h[(d * 2 + 1) * T + i]; }
      f.forward(re, im);
      if (this.n === M) { this.G.push([re, im]); continue; }
      const R = new Float64Array(this.n), I = new Float64Array(this.n);
      for (let k = 0; k < M / 2; k++) {
        R[k] = re[k]; I[k] = im[k];
        if (k) { R[this.n - k] = re[M - k]; I[this.n - k] = im[M - k]; }
      }
      // Retour en temporel pour borner la réponse suréchantillonnée (pas de repliement circulaire).
      this.fft.inverse(R, I);
      const len = (T * this.n) / M;
      for (let i = 0; i < this.n; i++) { R[i] = i < len ? R[i] / this.n : 0; I[i] = i < len ? I[i] / this.n : 0; }
      this.fft.forward(R, I);
      this.G.push([R, I]);
    }
  }

  // Énergies croisées (bruit rose, 100 Hz–10 kHz) entre enceintes virtuelles :
  // sert à ce que la taille d'un objet ne change pas artificiellement son niveau.
  crossEnergy(fs) {
    const s = this.speakers, w = new Float64Array(this.n);
    for (let k = 1; k < this.n / 2; k++) {
      const f = (k * fs) / this.n;
      if (f >= 100 && f <= 10000) w[k] = w[this.n - k] = 1 / k;
    }
    return s.map((a) => s.map((b) => {
      const [ar, ai] = this.G[a], [br, bi] = this.G[b];
      let e = 0;
      for (let k = 0; k < this.n; k++) if (w[k]) e += w[k] * (ar[k] * br[k] + ai[k] * bi[k]);
      return e;
    }));
  }

  // Répartition d'une source sur les filtres : liste [filtre, gain].
  route(src, p) {
    const k = this.level(src);
    return this.place(src, k === 1 ? p : { ...p, gain: p.gain * k });
  }

  place(src, p) {
    if (src.lfe) return [[LEFT, HALF * p.gain], [RIGHT, HALF * p.gain]];
    if (src.binaural === 'off') {
      const t = ((p.x + 1) * Math.PI) / 4;
      return [[LEFT, Math.cos(t) * p.gain], [RIGHT, Math.sin(t) * p.gain]];
    }
    if (src.azimuth != null) return [[nearest(src.azimuth, 0), p.gain]];
    if (p.w || p.d || p.h) {
      const g = panBlock('7.1.4', { ...p, zones: null, lock: false });
      let own = 0, sum = 0;
      for (let i = 0; i < g.length; i++) if (g[i]) {
        own += g[i] * g[i] * this.cross[i][i];
        for (let j = 0; j < g.length; j++) sum += g[i] * g[j] * this.cross[i][j];
      }
      const k = p.gain * Math.sqrt(own / Math.max(sum, own * 0.1));
      return g.map((v, i) => [this.speakers[i], v * k]).filter(([, v]) => v);
    }
    const dir = nearest(...roomToPolar(p.x, p.y, p.z));
    const r = Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) / 0.25;
    if (r >= 1) return [[dir, p.gain]];
    // Au centre de la tête la direction n'est plus définie : fondu vers un signal direct.
    const c = Math.cos((r * Math.PI) / 2) * HALF * p.gain;
    return [[dir, Math.sin((r * Math.PI) / 2) * p.gain], [LEFT, c], [RIGHT, c]];
  }

  bucket(i) {
    let b = this.buckets.get(i);
    if (!b) { b = this.pool.pop() ?? new Float64Array(this.block); b.fill(0); this.buckets.set(i, b); }
    return b;
  }

  // Ajoute x avec un fondu linéaire du routage `from` vers `to`.
  add(x, from, to) {
    const n = this.block;
    if (from === to) {
      for (const [i, g] of to) { const b = this.bucket(i); for (let k = 0; k < n; k++) b[k] += x[k] * g; }
      return;
    }
    const m = new Map();
    for (const [i, g] of from) m.set(i, [(m.get(i)?.[0] ?? 0) + g, 0]);
    for (const [i, g] of to) { const e = m.get(i) ?? [0, 0]; e[1] += g; m.set(i, e); }
    for (const [i, [a, z]] of m) {
      const b = this.bucket(i), s = (z - a) / n;
      for (let k = 0; k < n; k++) b[k] += x[k] * (a + s * k);
    }
  }

  // Convolue tous les accumulateurs et renvoie [gauche, droite] pour ce bloc.
  render() {
    const { n, block, zr, zi, yr, yi, out, tail } = this;
    const list = [...this.buckets];
    this.buckets.clear();
    yr.fill(0); yi.fill(0);
    for (let q = 0; q < list.length; q += 2) {
      const [ia, a] = list[q], [ib, b] = list[q + 1] ?? [ia, null];
      zr.fill(0); zi.fill(0);
      zr.set(a);
      if (b) zi.set(b);
      this.fft.forward(zr, zi);
      const [gar, gai] = this.G[ia], [gbr, gbi] = this.G[ib];
      for (let k = 0; k < n; k++) {
        const m = (n - k) & (n - 1);
        const ar = (zr[k] + zr[m]) / 2, ai = (zi[k] - zi[m]) / 2;
        const br = (zi[k] + zi[m]) / 2, bi = (zr[m] - zr[k]) / 2;
        yr[k] += ar * gar[k] - ai * gai[k] + br * gbr[k] - bi * gbi[k];
        yi[k] += ar * gai[k] + ai * gar[k] + br * gbi[k] + bi * gbr[k];
      }
      this.pool.push(a);
      if (b) this.pool.push(b);
    }
    if (list.length) this.fft.inverse(yr, yi);
    const T = n - block;
    [yr, yi].forEach((y, e) => {
      const o = out[e], t = tail[e];
      for (let k = 0; k < block; k++) o[k] = y[k] / n + (k < T ? t[k] : 0);
      for (let k = 0; k < T; k++) t[k] = y[block + k] / n;
    });
    return out;
  }
}
