// Rendu à la demande pour l'écoute et l'export : lecture à partir d'un instant
// quelconque, dans un seul format, avec sources coupées ou isolées.
import { parseWav, decode } from './wav.js';
import { buildScene } from './adm.js';
import { Voice, trimOf } from './analyze.js';
import { Binaural } from './binaural.js';
import { FORMATS } from './formats.js';

const N51 = 5, NG = 16; // gains d'une voix : 5 pour le 5.1, puis 11 pour le 7.1.4
const VIEW = 2; // une image de la salle tous les deux blocs (32 ms à 48 kHz)
const HALF = Math.SQRT1_2;

export class RenderStream {
  async open(reader) {
    this.reader = reader;
    this.wav = await parseWav(reader);
    this.scene = buildScene(this.wav);
    this.sampleRate = this.scene.sampleRate;
    this.stereo = this.scene.kind === 'stereo';
    this.tracks = this.stereo ? [0, 1] : [...new Set(this.scene.sources.map((s) => s.track))];
    this.block = 768 * (this.sampleRate >= 144000 ? 4 : this.sampleRate >= 72000 ? 2 : 1);
    this.size = this.block * 32; // environ une demi-seconde
    this.configure();
    this.seek(0);
    return this;
  }

  // `muted` : tableau de booléens, un par source. À faire suivre d'un seek().
  configure({ mode = 'bin', mode51 = 'auto', muted = [], profile = null } = {}) {
    if (this.stereo) mode = 'bin';
    this.mode = mode;
    this.muted = muted;
    this.names = FORMATS[mode];
    // Le stéréo est un repli du 5.1 : même downmix et mêmes trims, comme dans le Renderer.
    this.mode51 = mode51 !== 'auto' ? mode51 : this.scene.meta?.downmix51 ?? 'standard';
    this.trim = trimOf(this.scene, profile);
    this.levels = profile?.bin ?? null;
  }

  seek(seconds) {
    this.t = Math.max(0, Math.min(this.scene.frames, Math.round(seconds * this.sampleRate)));
    if (this.stereo) return;
    const binaural = this.mode === 'bin';
    if (binaural) {
      if (this.binFor !== JSON.stringify(this.levels)) { this.bin = new Binaural(this.sampleRate, this.levels); this.binFor = JSON.stringify(this.levels); }
      this.bin.reset();
    }
    this.voices = this.scene.sources.map((s) => new Voice(s, binaural ? null : this.mode51, this.trim, binaural ? this.bin : null).seek(this.t));
  }

  // Prochain morceau { start, out: [canaux], view }, ou null à la fin du titre.
  async next() {
    const n = Math.min(this.size, this.scene.frames - this.t);
    if (n <= 0) return null;
    const { fmt, data } = this.wav;
    const bytes = await this.reader.read(data.offset + this.t * fmt.blockAlign, n * fmt.blockAlign);
    if (bytes.length < n * fmt.blockAlign) throw new Error('Lecture interrompue : fichier modifié ou inaccessible.');
    const pcm = [];
    for (const c of this.tracks) pcm[c] = new Float32Array(this.size);
    decode(bytes, fmt, n, this.tracks, pcm);
    const start = this.t, B = this.block, step = B * VIEW;
    this.t += n;
    const S = this.stereo ? 0 : this.voices.length, C = this.names.length, count = Math.ceil(n / step);
    const view = { step: step / this.sampleRate, count, sources: new Float32Array(count * S * 4), out: new Float32Array(count * C) };
    let out;
    if (this.stereo) out = [pcm[0].slice(0, n), pcm[1].slice(0, n)];
    else {
      out = this.names.map(() => new Float32Array(this.size));
      for (let o = 0; o < n; o += B) this.renderBlock(pcm, out, start, o, B, view, Math.floor(o / step));
      if (n < this.size) out = out.map((c) => c.slice(0, n));
    }
    for (let c = 0; c < C; c++) for (let i = 0; i < n; i++) {
      const k = Math.floor(i / step) * C + c, a = Math.abs(out[c][i]);
      if (a > view.out[k]) view.out[k] = a;
    }
    return { start, out, view };
  }

  renderBlock(pcm, out, start, o, B, view, frame) {
    const cut = (b) => b.subarray(o, o + B);
    let speakers = null, lfe = null, five = null;
    if (this.mode !== 'bin') {
      speakers = new Array(NG).fill(null);
      if (this.mode === '7.1.4') [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11].forEach((c, k) => { speakers[N51 + k] = cut(out[c]); });
      else {
        five = this.mode === '2.0' ? Array.from({ length: N51 }, () => new Float32Array(B)) : [0, 1, 2, 4, 5].map((c) => cut(out[c]));
        five.forEach((b, k) => { speakers[k] = b; });
      }
      lfe = this.mode === '2.0' ? new Float32Array(B) : cut(out[3]); // Lo/Ro : LFE écarté, comme chez Dolby
    }
    this.voices.forEach((v, i) => {
      const x = cut(pcm[v.src.track]), t = start + o, q = (frame * this.voices.length + i) * 4;
      if (this.muted[i]) v.skip(t + B);
      else {
        v.process(x, t, B, speakers, lfe, null);
        if (t + B > v.src.start && t < v.src.end) {
          let peak = 0;
          for (let k = 0; k < B; k++) { const a = Math.abs(x[k]); if (a > peak) peak = a; }
          view.sources[q + 3] = Math.max(view.sources[q + 3], peak * v.to.p.gain);
        }
      }
      const p = v.now(t + B).p;
      view.sources[q] = p.x; view.sources[q + 1] = p.y; view.sources[q + 2] = p.z;
    });
    if (this.mode === 'bin') this.bin.render().forEach((e, c) => out[c].set(e, o));
    else if (this.mode === '2.0') {
      const [L, R, C, Ls, Rs] = five;
      for (let k = 0; k < B; k++) {
        out[0][o + k] = L[k] + HALF * (C[k] + Ls[k]);
        out[1][o + k] = R[k] + HALF * (C[k] + Rs[k]);
      }
    }
  }
}

// Ordre et masque WAVE-EX, comme les re-renders du Dolby Atmos Renderer : en 7.1.4, arrières avant côtés.
const WAVEX = { 2: [0x3, [0, 1]], 6: [0x3f, [0, 1, 2, 3, 4, 5]], 12: [0x2d63f, [0, 1, 2, 3, 6, 7, 4, 5, 8, 9, 10, 11]] };

// En-tête WAV PCM 24 bits, en RF64 au-delà de 4 Go.
export function wavHeader(channels, sampleRate, frames) {
  const data = frames * channels * 3, big = data + 200 > 0xffffffff;
  const u = new Uint8Array(big ? 104 : 68), v = new DataView(u.buffer);
  let p = 0;
  const id = (s) => { for (const c of s) u[p++] = c.charCodeAt(0); };
  const u32 = (x) => { v.setUint32(p, x, true); p += 4; };
  const u16 = (x) => { v.setUint16(p, x, true); p += 2; };
  const u64 = (x) => { v.setBigUint64(p, BigInt(x), true); p += 8; };
  id(big ? 'RF64' : 'RIFF'); u32(big ? 0xffffffff : u.length - 8 + data + (data & 1)); id('WAVE');
  if (big) { id('ds64'); u32(28); u64(u.length - 8 + data + (data & 1)); u64(data); u64(frames); u32(0); }
  id('fmt '); u32(40); u16(0xfffe); u16(channels); u32(sampleRate); u32(sampleRate * channels * 3); u16(channels * 3); u16(24);
  u16(22); u16(24); u32(WAVEX[channels][0]);
  for (const b of [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]) u[p++] = b;
  id('data'); u32(big ? 0xffffffff : data);
  return u;
}

// Rend tout le titre en WAV. `emit` reçoit les octets au fil de l'eau.
export async function exportWav(reader, { gain = 1, ...config }, emit, onProgress = () => {}) {
  const s = await new RenderStream().open(reader);
  s.configure(config);
  s.seek(0);
  const C = s.names.length, { frames } = s.scene;
  emit(wavHeader(C, s.sampleRate, frames));
  let clipped = 0;
  for (let c; (c = await s.next());) {
    const n = c.out[0].length, u = new Uint8Array(n * C * 3);
    for (let ch = 0; ch < C; ch++) {
      const d = c.out[WAVEX[C][1][ch]];
      for (let i = 0, p = ch * 3; i < n; i++, p += C * 3) {
        let q = Math.round(d[i] * gain * 8388608);
        if (q > 8388607) { q = 8388607; clipped++; } else if (q < -8388608) { q = -8388608; clipped++; }
        u[p] = q & 255; u[p + 1] = (q >> 8) & 255; u[p + 2] = (q >> 16) & 255;
      }
    }
    emit(u);
    onProgress(s.t / frames);
  }
  if ((frames * C * 3) & 1) emit(new Uint8Array(1));
  return { clipped, channels: C, sampleRate: s.sampleRate, frames };
}
