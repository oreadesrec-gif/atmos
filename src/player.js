// Lecteur : un worker calcule le binaural par morceaux, Web Audio les enchaîne.
const AHEAD = 2; // secondes calculées d'avance

export class Player {
  constructor(workerUrl, onChange, onError) {
    Object.assign(this, { workerUrl, onChange, onError, item: null, playing: false, live: new Set(), seq: 0, volume: 1 });
  }

  // À appeler depuis un clic : les navigateurs exigent un geste pour ouvrir le son.
  load(item, file, { sampleRate, duration, at = 0, gain = 1, play = true }) {
    this.close(true);
    Object.assign(this, { item, file, duration, ended: false });
    if (this.ctx?.sampleRate !== sampleRate) {
      this.ctx?.close();
      // Au taux du fichier : aucun rééchantillonnage, donc aucun raccord audible entre morceaux.
      this.ctx = new AudioContext({ sampleRate, latencyHint: 'playback' });
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
    }
    this.setGain(gain);
    this.worker = new Worker(this.workerUrl);
    this.worker.onmessage = ({ data }) => this.receive(data);
    this.worker.onerror = (e) => this.fail(e.message);
    this.worker.postMessage({ open: file });
    this.playing = play;
    this.seek(at);
  }

  setGain(g) { if (this.out) this.out.gain.value = g; }

  seek(t) {
    if (!this.item) return;
    for (const s of this.live) { s.onended = null; s.stop(); }
    this.live.clear();
    this.seq++;
    this.origin = Math.max(0, Math.min(this.duration, t));
    this.next = null; this.first = true; this.ended = this.done = false; this.waiting = false;
    this.worker.postMessage({ seek: this.origin, seq: this.seq });
    this.pull();
    if (this.playing) this.ctx.resume(); else this.ctx.suspend();
    this.onChange();
  }

  toggle() {
    if (this.ended) { this.playing = true; this.seek(0); return; }
    this.playing = !this.playing;
    if (this.playing) this.ctx.resume(); else this.ctx.suspend();
    this.onChange();
  }

  get position() {
    if (!this.item) return 0;
    if (this.ended) return this.duration;
    if (this.next === null) return this.origin;
    return Math.max(this.origin, Math.min(this.duration, this.origin + this.ctx.currentTime - this.base));
  }

  pull() {
    if (this.waiting || this.done || (this.next !== null && this.next - this.ctx.currentTime > AHEAD)) return;
    this.waiting = true;
    this.worker.postMessage({ pull: this.seq });
  }

  receive(d) {
    if (d.error) { this.fail(d.error); return; }
    if (d.seq !== this.seq || !this.item) return; // morceau demandé avant un déplacement
    this.waiting = false;
    if (!d.left) { this.done = true; if (!this.live.size) this.finish(); return; }
    const { ctx } = this;
    const buf = ctx.createBuffer(2, d.left.length, ctx.sampleRate);
    buf.copyToChannel(d.left, 0);
    buf.copyToChannel(d.right, 1);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    let to = this.out;
    if (this.first) { // fondu de 10 ms pour éviter un clic au départ
      const g = (to = ctx.createGain());
      g.connect(this.out);
      this.fade = g;
    }
    src.connect(to);
    const soon = ctx.currentTime + 0.05;
    if (this.next === null) { this.next = soon; this.base = soon; } else if (this.next < ctx.currentTime) { this.base += soon - this.next; this.next = soon; } // calcul en retard : on décale
    if (this.first) { this.fade.gain.setValueAtTime(0, this.next); this.fade.gain.linearRampToValueAtTime(1, this.next + 0.01); this.first = false; }
    src.start(this.next);
    this.next += buf.duration;
    this.live.add(src);
    src.onended = () => { this.live.delete(src); if (this.done && !this.live.size) this.finish(); else this.pull(); };
    this.pull();
  }

  finish() { this.ended = true; this.playing = false; this.ctx.suspend(); this.onChange(); }
  fail(message) { this.close(); this.onError(message || 'Lecture impossible.'); }

  close(silent = false) {
    for (const s of this.live) { s.onended = null; s.stop(); }
    this.live.clear();
    this.worker?.terminate();
    this.worker = null; this.item = null; this.playing = false; this.seq++;
    if (!silent) { this.ctx?.suspend(); this.onChange(); }
  }
}
