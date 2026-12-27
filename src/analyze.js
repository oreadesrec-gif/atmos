// Chaîne complète : lecture → rendu 5.1 / 7.1.4 / binaural → mesures.
import { parseWav, decode } from './wav.js';
import { buildScene } from './adm.js';
import { gains51, panBlock, LAWS } from './panner.js';
import { Meter } from './loudness.js';
import { Binaural } from './binaural.js';

// Pondérations BS.1770-4/5 : +1,5 dB entre 60° et 120° d'azimut au niveau des oreilles, LFE exclu.
const S = 1.41;
const BUS51 = { names: ['L', 'R', 'C', 'Ls', 'Rs', 'LFE'], w: [1, 1, 1, S, S, 0] };
const BUS714 = {
  names: ['L', 'R', 'C', 'Lss', 'Rss', 'Lrs', 'Rrs', 'Ltf', 'Rtf', 'Ltr', 'Rtr', 'LFE'],
  w: [1, 1, 1, S, S, 1, 1, 1, 1, 1, 1, 0],
};
const N51 = 5, NG = 16; // 5 gains 5.1 + 11 gains 7.1.4

export async function analyze(reader, { mode51 = 'auto', profile = null, onProgress = () => {}, onRender = null } = {}) {
  const wav = await parseWav(reader);
  const scene = buildScene(wav);
  const fs = scene.sampleRate;
  if (scene.frames < fs * 0.4) throw new Error('Fichier trop court pour une mesure de loudness (moins de 400 ms).');

  const mode = mode51 !== 'auto' ? mode51 : scene.meta?.downmix51 ?? 'standard';
  const bin = scene.kind === 'stereo' ? null : new Binaural(fs, profile?.bin);
  const B = bin ? bin.block : 4096;
  const meters = {};
  const has714 = bin && scene.layout !== '5.1';
  let voices = [];
  if (bin) {
    meters.m51 = new Meter(fs, BUS51.names, BUS51.w);
    if (has714) meters.m714 = new Meter(fs, BUS714.names, BUS714.w);
    voices = scene.sources.map((s) => new Voice(s, mode, trimOf(scene, profile), bin));
  }
  meters.binaural = new Meter(fs, ['G', 'D'], [1, 1]);

  const used = bin ? [...new Set(scene.sources.map((s) => s.track))] : [0, 1];
  const perRead = Math.max(1, Math.min(64, Math.floor(6e6 / (wav.fmt.blockAlign * B)))) * B;
  const pcm = [];
  for (const c of used) pcm[c] = new Float32Array(perRead);
  const out51 = BUS51.names.map(() => new Float32Array(B));
  const out714 = BUS714.names.map(() => new Float32Array(B));
  const speakers = [...out51.slice(0, N51), ...out714.slice(0, NG - N51)];

  const fetch = (t) => {
    const n = Math.min(perRead, scene.frames - t);
    return n > 0 ? reader.read(wav.data.offset + t * wav.fmt.blockAlign, n * wav.fmt.blockAlign) : null;
  };
  let next = fetch(0);
  for (let t = 0; t < scene.frames; t += perRead) {
    const bytes = await next;
    next = fetch(t + perRead); // lecture anticipée pendant le calcul
    next?.catch(() => {}); // l'erreur éventuelle est levée par le « await » suivant
    const n = Math.min(perRead, scene.frames - t);
    if (bytes.length < n * wav.fmt.blockAlign) throw new Error('Lecture interrompue : fichier modifié ou inaccessible.');
    decode(bytes, wav.fmt, n, used, pcm);
    for (let o = 0; o < n; o += B) {
      const len = Math.min(B, n - o);
      const cut = (c) => {
        if (len < B) pcm[c].fill(0, o + len, Math.min(perRead, o + B));
        return pcm[c].subarray(o, o + B);
      };
      if (!bin) { meters.binaural.process([cut(0), cut(1)], len); continue; }
      for (const b of out51) b.fill(0);
      for (const b of out714) b.fill(0);
      for (const v of voices) v.process(cut(v.src.track), t + o, B, speakers, out51[N51], out714[NG - N51]);
      const ears = bin.render();
      meters.m51.process(out51, len);
      meters.m714?.process(out714, len);
      meters.binaural.process(ears, len);
      onRender?.({ out51, out714, ears, len });
    }
    onProgress(Math.min(1, (t + n) / scene.frames));
  }

  const { sources, ...info } = scene;
  return {
    ...info, mode51: bin ? mode : null, duration: scene.frames / fs, channels: wav.fmt.channels, bits: wav.fmt.bits,
    sources: sources.map(({ name, kind, label, lfe, binaural, blocks, track }) => ({ name, kind, label, lfe, binaural, track, moves: blocks.length })),
    m51: meters.m51?.result() ?? null,
    m714: meters.m714?.result() ?? null,
    binaural: { ...meters.binaural.result(), simulated: !!bin },
  };
}

// Trims d'un master Atmos (automatiques par défaut) ; un simple WAV multicanal n'en a pas.
export const trimOf = (scene, profile) => (scene.kind === 'adm' ? { ...(scene.meta.trim51 ?? { auto: true }), law: LAWS[profile?.law ?? 0] } : null);

const NONE = new Float64Array(0);
const PARAMS = ['x', 'y', 'z', 'w', 'd', 'h', 'gain'];

// Une source et l'état d'interpolation de ses métadonnées.
export class Voice {
  constructor(src, mode, trim, bin) {
    Object.assign(this, { src, mode, trim, bin });
    this.i = -1;
    this.from = this.to = null;
    this.r0 = this.r1 = 0;
    this.route = null;
  }

  // Se place juste avant l'instant t ; le bloc précédent est rejoué pour retrouver
  // une éventuelle interpolation en cours.
  seek(t) {
    const { blocks } = this.src;
    let lo = 0, hi = blocks.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (blocks[m].start <= t) lo = m + 1; else hi = m; }
    this.i = Math.max(-1, lo - 3);
    return this;
  }

  // Source coupée : la trajectoire avance, le son non.
  skip(t) { this.advance(t - 1); this.route = null; }

  gains(b) {
    if (!this.mode) return NONE; // écoute seule : pas de rendu enceintes
    if (this.src.lfe) return Float64Array.of(b.gain);
    const g = Float64Array.from([...gains51(b, this.mode, this.trim, this.src.trimBypass, this.src.kind === 'bed'), ...panBlock('7.1.4', b)]);
    for (let k = 0; k < g.length; k++) g[k] *= b.gain;
    return g;
  }

  frac(t) { return t >= this.r1 ? 1 : (t - this.r0) / (this.r1 - this.r0); }

  now(t) {
    const f = this.frac(t);
    if (f >= 1) return this.to;
    const p = {};
    for (const k of PARAMS) p[k] = this.from.p[k] + (this.to.p[k] - this.from.p[k]) * f;
    return { p, g: this.from.g.map((v, k) => v + (this.to.g[k] - v) * f) };
  }

  advance(t) { // applique les blocs commençant à t ou avant
    const { blocks } = this.src;
    while (this.i + 1 < blocks.length && (blocks[this.i + 1].start <= t || this.i < 0)) {
      const b = blocks[++this.i];
      this.from = this.to ? this.now(b.start) : null;
      this.to = { p: b, g: this.gains(b) };
      this.r0 = b.start;
      this.r1 = this.from ? b.start + b.ramp : b.start;
      this.fresh = true;
    }
  }

  process(x, t0, n, speakers, lfe51, lfe714) {
    const { src, bin } = this;
    const t1 = t0 + n;
    if (src.end <= t0 || src.start >= t1) { this.advance(t0); this.route = null; return; }
    let silent = true;
    for (let k = 0; k < n; k++) if (x[k] !== 0) { silent = false; break; }
    if (silent) { this.advance(t1 - 1); this.route = null; return; }

    this.advance(t0);
    const before = bin && (this.route ?? bin.route(src, this.now(t0).p));
    this.fresh = false;
    const ramping = this.r1 > t0;
    if (src.start > t0 || src.end < t1) {
      x = x.slice();
      if (src.start > t0) x.fill(0, 0, src.start - t0);
      if (src.end < t1) x.fill(0, src.end - t0);
    }
    for (let a = t0; a < t1;) {
      this.advance(a);
      let b = t1;
      const nx = src.blocks[this.i + 1];
      if (nx && nx.start < b) b = nx.start;
      if (this.r1 > a && this.r1 < b) b = this.r1;
      if (speakers) this.mix(x, a - t0, b - t0, a, speakers, lfe51, lfe714);
      a = b;
    }
    if (!bin) return;
    const after = ramping || this.fresh ? bin.route(src, this.now(t1).p) : before;
    bin.add(x, before, after);
    this.route = after;
  }

  mix(x, s, e, t, speakers, lfe51, lfe714) {
    const g1 = this.to.g;
    const moving = t < this.r1;
    const outs = this.src.lfe ? [lfe51] : speakers;
    for (let c = 0; c < outs.length; c++) {
      const o = outs[c];
      if (!o) continue;
      if (!moving) {
        const g = g1[c];
        if (g) for (let k = s; k < e; k++) o[k] += x[k] * g;
      } else {
        const a = this.from.g[c], z = g1[c];
        if (!a && !z) continue;
        const d = (z - a) / (this.r1 - this.r0);
        let g = a + d * (t - this.r0);
        for (let k = s; k < e; k++, g += d) o[k] += x[k] * g;
      }
    }
    if (this.src.lfe && lfe714) for (let k = s, l = lfe51; k < e; k++) lfe714[k] = l[k];
  }
}
