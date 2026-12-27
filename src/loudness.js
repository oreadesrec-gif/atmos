// Mesure ITU-R BS.1770 (intégrée, true peak) et EBU R128 (M, S, LRA).

const OFFSET = -0.691;
export const toLufs = (e) => (e > 0 ? OFFSET + 10 * Math.log10(e) : -Infinity);

// Filtre K, recalculé pour toute fréquence d'échantillonnage.
export function kCoefs(fs) {
  let K = Math.tan((Math.PI * 1681.974450955533) / fs);
  let Q = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const s1 = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
  K = Math.tan((Math.PI * 38.13547087602444) / fs);
  Q = 0.5003270373238773;
  a0 = 1 + K / Q + K * K;
  return [s1, [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]];
}

const TAPS = 32; // par phase
const phaseCache = new Map();
function tpPhases(over) {
  if (phaseCache.has(over)) return phaseCache.get(over);
  const n = TAPS * over;
  const i0 = (x) => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / 2 / k) ** 2; s += t; } return s; };
  const beta = 8;
  const phases = [];
  for (let p = 1; p < over; p++) {
    const h = new Float64Array(TAPS);
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const t = k - TAPS / 2 + p / over; // retard fractionnaire
      const w = (2 * t * over) / n;
      h[k] = (Math.sin(Math.PI * t) / (Math.PI * t)) * (i0(beta * Math.sqrt(Math.max(0, 1 - w * w))) / i0(beta));
      sum += h[k];
    }
    for (let k = 0; k < TAPS; k++) h[k] /= sum;
    phases.push(h);
  }
  const r = { phases, bound: Math.max(1, ...phases.map((h) => h.reduce((s, v) => s + Math.abs(v), 0))) };
  phaseCache.set(over, r);
  return r;
}

class TruePeak {
  constructor(fs, block) {
    this.over = fs < 80000 ? 4 : fs < 160000 ? 2 : 1;
    Object.assign(this, tpPhases(this.over));
    this.buf = new Float32Array(TAPS + block);
    this.max = 0; this.at = 0; this.n = 0;
  }
  process(x, len) {
    const H = TAPS;
    if (this.buf.length < H + len) { const b = new Float32Array(H + len); b.set(this.buf.subarray(0, H)); this.buf = b; }
    const { buf, phases, bound } = this;
    buf.set(x.subarray(0, len), H);
    // Le calcul complet n'est fait que là où le pic peut dépasser le maximum connu
    // (majorant : pic d'échantillon × norme L1 du filtre).
    const SUB = 64;
    for (let s = 0; s < len; s += SUB) {
      const e = Math.min(len, s + SUB);
      let pk = 0;
      for (let i = s + 1; i < e + H; i++) { const v = Math.abs(buf[i]); if (v > pk) pk = v; }
      if (pk * bound <= this.max) continue;
      for (let i = s; i < e; i++) {
        const c = i + H / 2;
        let m = Math.abs(buf[c]);
        for (const h of phases) {
          let a = 0;
          for (let k = 0, j = i + H; k < TAPS; k++, j--) a += h[k] * buf[j];
          a = Math.abs(a);
          if (a > m) m = a;
        }
        if (m > this.max) { this.max = m; this.at = this.n + i - H / 2; }
      }
    }
    buf.copyWithin(0, len, len + H);
    this.n += len;
  }
}

export class Meter {
  // weights[c] = 0 : canal exclu de la loudness (LFE) mais inclus dans le true peak.
  constructor(fs, names, weights) {
    this.fs = fs; this.names = names; this.w = weights;
    this.k = kCoefs(fs);
    this.z = names.map(() => new Float64Array(4));
    this.tp = names.map(() => new TruePeak(fs, 2048));
    this.sum = names.map(() => 0);
    this.hopLen = Math.round(fs / 10);
    this.fill = 0;
    this.hops = [];
  }

  process(chans, len) {
    const [[b0, b1, b2, a1, a2], [, , , c1, c2]] = this.k;
    for (let off = 0; off < len;) {
      const n = Math.min(len - off, this.hopLen - this.fill);
      for (let c = 0; c < chans.length; c++) {
        if (!this.w[c]) continue;
        const x = chans[c], z = this.z[c];
        let [p, q, r, s] = z, acc = 0;
        for (let i = off, e = off + n; i < e; i++) {
          const v = x[i];
          const y = b0 * v + p;
          p = b1 * v - a1 * y + q;
          q = b2 * v - a2 * y;
          const u = y + r;
          r = -2 * y - c1 * u + s;
          s = y - c2 * u;
          acc += u * u;
        }
        // Évite les nombres dénormalisés pendant les silences.
        z[0] = Math.abs(p) < 1e-30 ? 0 : p; z[1] = Math.abs(q) < 1e-30 ? 0 : q;
        z[2] = Math.abs(r) < 1e-30 ? 0 : r; z[3] = Math.abs(s) < 1e-30 ? 0 : s;
        this.sum[c] += acc;
      }
      off += n;
      this.fill += n;
      if (this.fill === this.hopLen) {
        let e = 0;
        for (let c = 0; c < this.sum.length; c++) { e += this.w[c] * this.sum[c]; this.sum[c] = 0; }
        this.hops.push(e / this.hopLen);
        this.fill = 0;
      }
    }
    for (let c = 0; c < chans.length; c++) this.tp[c].process(chans[c], len);
  }

  result() {
    const zero = [new Float32Array(TAPS)];
    for (const t of this.tp) t.process(zero[0], TAPS); // vide la mémoire du filtre
    const hops = Float64Array.from(this.hops);
    const db = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
    const peaks = this.names.map((name, c) => ({ name, db: db(this.tp[c].max), at: Math.max(0, this.tp[c].at) / this.fs }));
    const top = peaks.reduce((a, b) => (b.db > a.db ? b : a));
    return { hops, integrated: integrated([hops]), lra: loudnessRange(hops), ...maxima(hops), truePeak: top.db, truePeakAt: top.at, truePeakChannel: top.name, peaks };
  }
}

export function sliding(hops, n) {
  const out = new Float64Array(Math.max(0, hops.length - n + 1));
  for (let i = 0; i < out.length; i++) { let s = 0; for (let k = 0; k < n; k++) s += hops[i + k]; out[i] = s / n; }
  return out;
}

const ABS = 10 ** ((-70 - OFFSET) / 10);

// Accepte plusieurs programmes : les blocs sont mis en commun (loudness d'album).
export function integrated(list) {
  let s = 0, n = 0;
  const blocks = list.map((h) => sliding(h, 4));
  for (const b of blocks) for (const e of b) if (e > ABS) { s += e; n++; }
  if (!n) return -Infinity;
  const gate = (s / n) * 0.1;
  s = 0; n = 0;
  for (const b of blocks) for (const e of b) if (e > ABS && e > gate) { s += e; n++; }
  return toLufs(s / n);
}

export function loudnessRange(hops) {
  const st = sliding(hops, 30).filter((e) => e > ABS);
  if (!st.length) return 0;
  const gate = (st.reduce((a, b) => a + b, 0) / st.length) * 0.01;
  const v = st.filter((e) => e > gate).sort();
  const at = (p) => v[Math.round((v.length - 1) * p)];
  return toLufs(at(0.95)) - toLufs(at(0.1));
}

function maxima(hops) {
  const mx = (a) => { let m = 0; for (const v of a) if (v > m) m = v; return toLufs(m); };
  return { maxM: mx(sliding(hops, 4)), maxS: mx(sliding(hops, 30)) };
}
