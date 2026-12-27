// Panoramique « allocentrique » (cube de salle) de la Rec. ITU-R BS.2127 §7.3,
// contribution Dolby : sin/cos successif sur z (plans), y (rangées), x (colonnes),
// et étendue d'objet par 40×40×20 sources virtuelles séparables.

export const LAYOUTS = {
  '5.1': { names: ['L', 'R', 'C', 'Ls', 'Rs'], pos: [[-1, 1, 0], [1, 1, 0], [0, 1, 0], [-1, -1, 0], [1, -1, 0]] },
  '7.1': {
    names: ['L', 'R', 'C', 'Lss', 'Rss', 'Lrs', 'Rrs'],
    pos: [[-1, 1, 0], [1, 1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0], [-1, -1, 0], [1, -1, 0]],
  },
  '7.1.4': {
    names: ['L', 'R', 'C', 'Lss', 'Rss', 'Lrs', 'Rrs', 'Ltf', 'Rtf', 'Ltr', 'Rtr'],
    pos: [[-1, 1, 0], [1, 1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0], [-1, -1, 0], [1, -1, 0],
      [-1, 1, 1], [1, 1, 1], [-1, -1, 1], [1, -1, 1]],
  },
};

// Gain d'un point `v` vers l'enceinte à `s`, parmi les coordonnées disponibles `all`.
function axisGain(v, s, all) {
  let lo = -Infinity, hi = Infinity;
  for (const c of all) {
    if (c <= v && c > lo) lo = c;
    if (c >= v && c < hi) hi = c;
  }
  if (lo === -Infinity) return s === hi ? 1 : 0;
  if (hi === Infinity) return s === lo ? 1 : 0;
  if (lo === hi) return s === lo ? 1 : 0;
  const t = (((v - lo) / (hi - lo)) * Math.PI) / 2;
  return s === lo ? Math.cos(t) : s === hi ? Math.sin(t) : 0;
}

const N = 40, NZ = 20;
const lin = (n, a, b) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const XS = lin(N, -1, 1), ZS = lin(NZ, 0, 1);
const WZC = ZS.map((z) => Math.cos((z * Math.PI * 3) / 7));

export class Panner {
  constructor(pos) {
    this.pos = pos;
    this.n = pos.length;
    this.zs = [...new Set(pos.map((p) => p[2]))];
    this.ys = pos.map((p) => [...new Set(pos.filter((q) => q[2] === p[2]).map((q) => q[1]))]);
    this.xs = pos.map((p) => pos.filter((q) => q[2] === p[2] && q[1] === p[1]).map((q) => q[0]));
    this.line = pos.every((p) => p[1] === pos[0][1] && p[2] === pos[0][2]);
    this.planar = this.zs.length === 1;
    this.dim = [0, 1, 2].filter((k) => pos.some((p) => p[k] !== pos[0][k])).length;
    this.tables = null;
  }

  point(x, y, z) {
    return this.pos.map((p, i) =>
      axisGain(z, p[2], this.zs) * axisGain(y, p[1], this.ys[i]) * axisGain(x, p[0], this.xs[i]));
  }

  gains(x, y, z, w = 0, d = 0, h = 0) {
    return w || d || h ? this.extent(x, y, z, w, d, h) : this.point(x, y, z);
  }

  extent(x, y, z, w, d, h) {
    this.tables ??= this.pos.map((p, i) => ({
      x: XS.map((v) => axisGain(v, p[0], this.xs[i])),
      y: XS.map((v) => axisGain(v, p[1], this.ys[i])),
      z: ZS.map((v) => axisGain(v, p[2], this.zs)),
    }));
    z = Math.max(0, z);
    // L'ADM fournit largeur (x), profondeur (y), hauteur (z).
    const sx = Math.max(scaleSize(w), 2 / (N - 1));
    const sy = Math.max(scaleSize(d), 2 / (N - 1));
    const sz = Math.max(scaleSize(h), 2 / (NZ - 1));
    let eff;
    if (this.line) eff = sx;
    else if (this.planar) eff = 0.75 * Math.max(sx, sy) + 0.25 * Math.min(sx, sy);
    else {
      const [a, b, c] = [sx, sy, sz].sort((p, q) => p - q);
      eff = (6 * c + 2 * b + a) / 9;
    }
    const p = eff <= 0.5 ? 6 : 6 - (4 * (eff - 0.5)) / 2.3;
    const mu = this.mu(sx, sy, sz, x, y, z);

    const wx = XS.map((v) => win((1.5 * (v - x)) / (2 * sx)));
    const wy = XS.map((v) => win((1.5 * (v - y)) / (2 * sy)));
    const wz = ZS.map((v, i) => win((1.5 * (v - z)) / sz) * WZC[i]);

    const inside = [], bound = [];
    for (const t of this.tables) {
      const fx = accum(t.x, wx, p), fy = accum(t.y, wy, p), fz = accum(t.z, wz, p);
      const e = (g, u, i) => (g[i] * u[i]) ** p;
      inside.push(fx * fy * fz);
      bound.push((e(t.x, wx, 0) + e(t.x, wx, N - 1)) * fy * fz
        + fx * (e(t.y, wy, 0) + e(t.y, wy, N - 1)) * fz
        + fx * fy * (e(t.z, wz, 0) + e(t.z, wz, NZ - 1)));
    }
    norm(inside);
    const size = norm(inside.map((v, i) => (bound[i] + mu * v) ** (1 / p)));
    if (eff >= 0.2) return size;
    const a = (eff * Math.PI) / 0.4;
    const pt = this.point(x, y, z);
    return norm(pt.map((v, i) => Math.cos(a) * v + Math.sin(a) * size[i]));
  }

  mu(sx, sy, sz, x, y, z) {
    const s = [sx, sy, sz].slice(0, this.dim);
    const b = Math.min(...[x, y, z].slice(0, this.dim).map((v) => Math.min(v + 1, 1 - v)));
    const prod = s.reduce((m, v) => m * edge(v, b), 1);
    return this.dim === 1 ? prod ** 3 : this.dim === 2 ? prod ** 1.5 : prod;
  }
}

function edge(s, b) {
  if (b >= 2 * s && b >= 0.4) return (Math.max(2 * s, 0.4) ** 3 / (0.32 * s)) ** (1 / 3);
  return ((b / 2) * (b / 0.4) ** 2) ** (1 / 3);
}
function scaleSize(v) {
  const X = [0, 0.2, 0.5, 0.75, 1], Y = [0, 0.3, 1, 1.8, 2.8];
  if (v >= 1) return 2.8;
  for (let i = 1; i < 5; i++) if (v <= X[i]) return Y[i - 1] + ((v - X[i - 1]) * (Y[i] - Y[i - 1])) / (X[i] - X[i - 1]);
  return 0;
}
const win = (u) => 10 ** -Math.min(u ** 4, 6.5);
function accum(g, w, p) {
  let s = 0;
  for (let i = 0; i < g.length; i++) if (g[i]) s += (g[i] * w[i]) ** p;
  return s < 10 ** -6.5 ? 0 : s;
}
function norm(v) {
  const l = Math.hypot(...v);
  for (let i = 0; i < v.length; i++) v[i] = l > 1e-16 ? v[i] / l : 0;
  return v;
}

// --- Rendu d'un bloc de métadonnées ---------------------------------------

const PAN = Object.fromEntries(Object.entries(LAYOUTS).map(([k, l]) => [k, new Panner(l.pos)]));
const maskCache = new Map();

// Zones exclues : panoramique recalculé sur les enceintes restantes.
function excluded(layout, zones) {
  const { pos } = LAYOUTS[layout];
  const e = 1e-6;
  const ex = pos.map((p) => zones.some((z) =>
    p[0] - e < z[1] && p[1] - e < z[3] && p[2] - e < z[5] && p[0] + e > z[0] && p[1] + e > z[2] && p[2] + e > z[4]));
  pos.forEach((c, i) => {
    if (ex[i] && Math.abs(c[0]) === 1 && Math.abs(c[1]) !== 1)
      pos.forEach((q, k) => { if (q[1] === c[1] && q[2] === c[2]) ex[k] = true; });
  });
  return ex.every(Boolean) ? ex.map(() => false) : ex;
}

export function panBlock(layout, b, y = b.y) {
  const { pos } = LAYOUTS[layout];
  let panner = PAN[layout], ex = null;
  if (b.zones) {
    ex = excluded(layout, b.zones);
    const key = layout + ex.map(Number).join('');
    if (!maskCache.has(key)) maskCache.set(key, new Panner(pos.filter((_, i) => !ex[i])));
    panner = maskCache.get(key);
  }
  let { x, z } = b;
  if (b.lock) [x, y, z] = snap(panner.pos, x, y, z, b.lockDist);
  const g = panner.gains(x, y, z, b.w, b.d, b.h);
  if (!ex) return g;
  let j = 0;
  return ex.map((e) => (e ? 0 : g[j++]));
}

function snap(pos, x, y, z, max) {
  let best = null, bd = Infinity;
  for (const p of pos) {
    const [dx, dy, dz] = [x - p[0], y - p[1], z - p[2]];
    if (max != null && Math.hypot(dx, dy, dz) > max + 1e-5) continue;
    const d = Math.sqrt(dx * dx / 16 + dy * dy * 4 + dz * dz * 32);
    if (d < bd - 1e-5) { bd = d; best = p; }
  }
  return best ?? [x, y, z];
}

const dB = (v) => 10 ** (v / 20);

// Trims : atténuation par source, avant le rendu, selon sa position. D'après la
// documentation du Renderer 5.5 : −3 dB par défaut (surrounds, plafonds), et maximum
// des deux trims (au plafond, la position avant/arrière ne compte plus). La forme de la
// rampe entre l'avant (y = 1) et le plein effet n'est pas publiée : plusieurs lois sont
// proposées, src/learn.js choisit d'après un export réel. LAWS[0] est la loi par défaut.
export const LAWS = [];
for (const beds of [true, false]) for (const full of [0, -1]) for (const p of [1, 0.5, 2]) LAWS.push({ beds, full, p });
LAWS.push({ none: true }, { out: true }); // sans trim ; surround appliqué en sortie sur Ls/Rs
export const AUTO = { center: 0, surround: -3, height: -3 };
const valuesOf = (t) => (!t || t.auto ? AUTO : t);

export function trimDb(b, trim, bed) {
  const law = trim.law ?? LAWS[0], v = valuesOf(trim);
  if (law.none || law.out || (bed && !law.beds)) return 0;
  const y = Math.max(0, Math.min(1, (1 - b.y) / (1 - law.full))) ** law.p, z = Math.max(0, Math.min(1, b.z));
  const s = v.surround * y, h = v.height * z;
  return Math.abs(s) > Math.abs(h) ? s : h;
}

// Gains 5.1 [L R C Ls Rs] selon le downmix choisi dans le Renderer. `trim` null : aucun trim.
export function gains51(b, mode, trim, bypass, bed = false) {
  let g;
  if (mode === 'direct') g = panBlock('5.1', b);
  else if (mode === 'balance') g = panBlock('5.1', b, Math.max(-1, 2 * b.y - 1)); // position Y × 2 (TS 103 420, warp_mode 1)
  else {
    const [L, R, C, Lss, Rss, Lrs, Rrs] = panBlock('7.1', b);
    g = mode === 'plii'
      ? [L, R, C, Lss + dB(-1.2) * Lrs + dB(-6.2) * Rrs, Rss + dB(-6.2) * Lrs + dB(-1.2) * Rrs]
      : [L, R, C, Lss + Lrs, Rss + Rrs];
  }
  if (!trim || bypass || trim.law?.none) return g;
  const v = valuesOf(trim);
  const k = dB(trim.law?.out ? v.height * Math.max(0, Math.min(1, b.z)) : trimDb(b, trim, bed)), s = trim.law?.out ? k * dB(v.surround) : k;
  return [g[0] * k, g[1] * k, g[2] * k * dB(v.center), g[3] * s, g[4] * s];
}
