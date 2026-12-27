// Rendu binaural à la demande, pour l'écoute : lecture à partir d'un instant
// quelconque, sans calculer les rendus 5.1 et 7.1.4.
import { parseWav, decode } from './wav.js';
import { buildScene } from './adm.js';
import { Voice } from './analyze.js';
import { Binaural } from './binaural.js';

export class BinauralStream {
  async open(reader) {
    this.reader = reader;
    this.wav = await parseWav(reader);
    this.scene = buildScene(this.wav);
    this.sampleRate = this.scene.sampleRate;
    this.tracks = this.scene.kind === 'stereo' ? [0, 1] : [...new Set(this.scene.sources.map((s) => s.track))];
    this.seek(0);
    return this;
  }

  seek(seconds) {
    this.t = Math.max(0, Math.min(this.scene.frames, Math.round(seconds * this.sampleRate)));
    if (this.scene.kind === 'stereo') { this.size = 768 * 32; return; }
    this.bin ??= new Binaural(this.sampleRate);
    this.bin.reset();
    this.size = this.bin.block * 32; // environ une demi-seconde
    this.voices = this.scene.sources.map((s) => new Voice(s, null, null, this.bin).seek(this.t));
  }

  // Prochain morceau [gauche, droite], ou null à la fin du titre.
  async next() {
    const n = Math.min(this.size, this.scene.frames - this.t);
    if (n <= 0) return null;
    const { fmt, data } = this.wav;
    const bytes = await this.reader.read(data.offset + this.t * fmt.blockAlign, n * fmt.blockAlign);
    if (bytes.length < n * fmt.blockAlign) throw new Error('Lecture interrompue : fichier modifié ou inaccessible.');
    const pcm = [];
    for (const c of this.tracks) pcm[c] = new Float32Array(this.size);
    decode(bytes, fmt, n, this.tracks, pcm);
    const start = this.t;
    this.t += n;
    if (this.scene.kind === 'stereo') return { start, left: pcm[0].slice(0, n), right: pcm[1].slice(0, n) };
    const left = new Float32Array(n), right = new Float32Array(n), B = this.bin.block;
    for (let o = 0; o < n; o += B) {
      for (const v of this.voices) v.process(pcm[v.src.track].subarray(o, o + B), start + o, B, null);
      const [l, r] = this.bin.render(), len = Math.min(B, n - o);
      left.set(l.subarray(0, len), o);
      right.set(r.subarray(0, len), o);
    }
    return { start, left, right };
  }
}
