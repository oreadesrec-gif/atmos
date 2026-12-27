// Lecteur : un worker calcule le son par morceaux, Web Audio les enchaîne.
// Changer de rendu, de source ou de solo pendant la lecture se fait sans coupure :
// l'ancien signal joue jusqu'à ce que le nouveau soit prêt, au même endroit du titre.
const AHEAD = 2; // secondes calculées d'avance
const FADE = 0.012;

export class Player {
  constructor(workerUrl, onChange, onError) {
    Object.assign(this, { workerUrl, onChange, onError, item: null, spec: null, playing: false, live: new Set(), frames: [], seq: 0 });
  }

  // spec = { id, file, mode, mode51, muted, gain, channels, sampleRate, duration }
  // À appeler depuis un clic : les navigateurs exigent un geste pour ouvrir le son.
  load(item, spec, at = 0, play = true) {
    if (this.ctx?.sampleRate !== spec.sampleRate) {
      this.silence();
      this.ctx?.close();
      // Au taux du fichier : aucun rééchantillonnage, donc aucun raccord audible entre morceaux.
      this.ctx = new AudioContext({ sampleRate: spec.sampleRate, latencyHint: 'playback' });
      this.ctx.destination.channelInterpretation = 'discrete';
    }
    if (spec.channels > this.maxChannels) throw new Error(`votre sortie audio n’a que ${this.maxChannels} canaux.`);
    if (this.item !== item) { this.worker?.terminate(); this.worker = null; }
    if (!this.worker) {
      this.worker = new Worker(this.workerUrl);
      this.worker.onmessage = ({ data }) => this.receive(data);
      this.worker.onerror = (e) => this.fail(e.message);
    }
    this.item = item; this.spec = spec; this.playing = play;
    this.seek(at);
  }

  get maxChannels() { return this.ctx?.destination.maxChannelCount ?? 2; }

  silence() {
    for (const s of this.live) { s.onended = null; s.stop(); }
    this.live.clear();
    this.frames = [];
  }

  request(at) {
    this.seq++;
    this.first = true; this.done = this.ended = false; this.waiting = false;
    const { id, file, mode, mode51, muted, profile } = this.spec;
    this.worker.postMessage({ render: { id, file, mode, mode51, muted, profile, at, seq: this.seq } });
    this.pull();
  }

  seek(t) {
    if (!this.item) return;
    this.silence();
    const { channels } = this.spec, d = this.ctx.destination;
    if (d.channelCount !== Math.max(2, channels)) d.channelCount = Math.max(2, channels);
    this.origin = Math.max(0, Math.min(this.duration, t));
    this.base = this.next = this.due = null;
    this.request(this.origin);
    if (this.playing) this.ctx.resume(); else this.ctx.suspend();
    this.onChange();
  }

  // Nouveau réglage sur le même titre, sans interrompre l'écoute si possible.
  change(spec) {
    const same = spec.channels === this.spec.channels && spec.sampleRate === this.spec.sampleRate;
    const at = this.position;
    if (!same || !this.playing || this.base === null) { this.load(this.item, spec, Math.min(at, spec.duration), this.playing); return; }
    this.spec = spec;
    const target = Math.min(this.duration, at + 0.15);
    this.due = { origin: target, base: this.base + target - this.origin };
    this.request(target);
    this.onChange();
  }

  setGain(g) {
    if (!this.spec || this.spec.gain === g) return;
    this.spec.gain = this.busGain = g;
    this.bus?.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
  }

  toggle() {
    if (this.ended) { this.playing = true; this.seek(0); return; }
    this.playing = !this.playing;
    if (this.playing) this.ctx.resume(); else this.ctx.suspend();
    this.onChange();
  }

  get duration() { return this.spec?.duration ?? 0; }

  get position() {
    if (!this.item) return 0;
    if (this.ended) return this.duration;
    if (this.base === null) return this.origin;
    return Math.max(this.origin, Math.min(this.duration, this.origin + this.ctx.currentTime - this.base));
  }

  // Image de la salle correspondant à ce qui s'entend maintenant.
  get view() {
    if (!this.ctx) return null;
    const { frames } = this, t = this.ctx.currentTime;
    while (frames.length > 1 && frames[1].t <= t) frames.shift();
    return frames[0] ?? null;
  }

  pull() {
    if (this.waiting || this.done || (!this.first && this.next - this.ctx.currentTime > AHEAD)) return;
    this.waiting = true;
    this.worker.postMessage({ pull: this.seq });
  }

  receive(d) {
    if (d.error) { this.fail(d.error); return; }
    if (d.seq !== this.seq || !this.item) return; // morceau demandé avant un changement
    this.waiting = false;
    if (!d.out) { this.done = true; if (!this.live.size) this.finish(); return; }
    const { ctx } = this, now = ctx.currentTime, length = d.out[0].length / ctx.sampleRate;
    let when, offset = 0;
    if (this.first) {
      const due = this.due ??= { origin: this.origin, base: now + 0.05 };
      due.next ??= due.base;
      when = Math.max(due.next, now + 0.02);
      offset = when - due.next;
      due.next += length;
      if (offset >= length) { this.pull(); return; } // calcul en retard sur la lecture : on rattrape
      this.enter(when);
      Object.assign(this, { origin: due.origin, base: due.base, next: due.next - length, due: null, first: false });
    } else {
      if (this.next < now) { const soon = now + 0.05; this.base += soon - this.next; this.next = soon; } // calcul en retard : on décale
      when = this.next;
    }
    const buf = ctx.createBuffer(d.out.length, d.out[0].length, ctx.sampleRate);
    d.out.forEach((c, i) => buf.copyToChannel(c, i));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.bus);
    src.start(when, offset);
    const S = d.view.sources.length / d.view.count, C = d.out.length;
    for (let k = 0; k < d.view.count; k++) this.frames.push({ t: this.next + k * d.view.step, sources: d.view.sources.subarray(k * S, (k + 1) * S), out: d.view.out.subarray(k * C, (k + 1) * C) });
    this.next += length;
    this.live.add(src);
    src.onended = () => { this.live.delete(src); if (this.done && !this.live.size) this.finish(); else this.pull(); };
    this.pull();
  }

  // Fondu croisé entre l'ancien signal et le nouveau.
  enter(when) {
    const { ctx } = this;
    if (this.live.size) {
      this.bus.gain.cancelScheduledValues(0);
      this.bus.gain.setValueAtTime(this.busGain, when);
      this.bus.gain.linearRampToValueAtTime(0, when + FADE);
      for (const s of this.live) { s.onended = null; s.stop(when + FADE); }
      this.live.clear();
    }
    this.frames = this.frames.filter((f) => f.t < when);
    const bus = (this.bus = ctx.createGain());
    bus.channelCount = this.spec.channels; bus.channelCountMode = 'explicit'; bus.channelInterpretation = 'discrete';
    this.busGain = this.spec.gain;
    bus.gain.setValueAtTime(0, when);
    bus.gain.linearRampToValueAtTime(this.spec.gain, when + FADE);
    bus.connect(ctx.destination);
  }

  finish() { this.ended = true; this.playing = false; this.frames = []; this.ctx.suspend(); this.onChange(); }
  fail(message) { this.close(); this.onError(message || 'lecture impossible.'); }

  close() {
    this.silence();
    this.worker?.terminate();
    this.worker = this.item = this.spec = null;
    this.playing = false; this.seq++;
    this.ctx?.suspend();
    this.onChange();
  }
}
