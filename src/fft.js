// FFT complexe radix-2 en place.
export class FFT {
  constructor(n) {
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / n); this.sin[i] = -Math.sin((2 * Math.PI * i) / n); }
    this.rev = new Uint32Array(n);
    for (let i = 1, bits = Math.log2(n); i < n; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  }
  forward(re, im) {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let h = 1, st = n >> 1; h < n; h <<= 1, st >>= 1)
      for (let i = 0; i < n; i += h << 1)
        for (let j = i, k = 0; j < i + h; j++, k += st) {
          const wr = cos[k], wi = sin[k], l = j + h;
          const xr = re[l] * wr - im[l] * wi, xi = re[l] * wi + im[l] * wr;
          re[l] = re[j] - xr; im[l] = im[j] - xi;
          re[j] += xr; im[j] += xi;
        }
  }
  inverse(re, im) { // non normalisée
    this.forward(im, re);
  }
}
