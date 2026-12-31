// Illustration de l'accueil : une salle 7.1.4 en perspective, vue depuis le fond.
// Repère de la salle : x −1..1 (gauche, droite), y −1..1 (fond, écran), z 0..1.
const P = ([x, y, z]) => { const s = 1 / (1 + (y + 1) * 0.42); return [320 + x * 306 * s, 196 + (0.56 - z) * 400 * s]; };
const path = (pts) => `M${pts.map((p) => P(p).map((v) => v.toFixed(1)).join(' ')).join('L')}Z`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

export function drawRoom3d(root, svg) {
  const add = (d, fill, more = {}) => root.append(svg('path', { d, fill, ...more }));
  const quad = (a, b, c, d, fill) => add(path([a, b, c, d]), fill);
  quad([-1, -1, 0], [-1, 1, 0], [1, 1, 0], [1, -1, 0], '#e3b91f');
  quad([-1, -1, 1], [-1, 1, 1], [1, 1, 1], [1, -1, 1], '#fff0b0');
  quad([-1, -1, 0], [-1, 1, 0], [-1, 1, 1], [-1, -1, 1], '#f3ca35');
  quad([1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1], '#fbdc6a');
  quad([-1, 1, 0], [1, 1, 0], [1, 1, 1], [-1, 1, 1], '#ffe88f');
  quad([-0.62, 0.99, 0.32], [0.62, 0.99, 0.32], [0.62, 0.99, 0.82], [-0.62, 0.99, 0.82], '#fffbe9'); // écran

  // Enceinte : pavé, dont la face avant (vers `to`) porte la membrane.
  const speaker = (c, [w, d, h], axis, sign) => {
    const at = (i, j, k) => [c[0] + i * w, c[1] + j * d, c[2] + k * h];
    const faces = [];
    for (const [ax, shade] of [[0, '#2b343c'], [1, '#1a2026'], [2, '#3a454e']]) for (const s of [1, -1]) {
      const o = [0, 1, 2].filter((q) => q !== ax), v = (p, q) => { const r = [0, 0, 0]; r[ax] = s; r[o[0]] = p; r[o[1]] = q; return at(...r); };
      const pts = [v(-1, -1), v(1, -1), v(1, 1), v(-1, 1)];
      const seen = ax === 1 ? s < 0 : ax === 0 ? Math.sign(c[0]) === -s && Math.abs(c[0]) > 0.05 : (c[2] > 0.56) === (s < 0);
      if (seen) faces.push({ pts, shade, front: ax === axis && s === sign, ax, s });
    }
    faces.sort((a, b) => (a.ax === 1) - (b.ax === 1));
    for (const f of faces) {
      add(path(f.pts), f.shade);
      if (!f.front) continue;
      const mid = mix(f.pts[0], f.pts[2], 0.5), u = mix(f.pts[1], f.pts[0], 0.5).map((v, i) => v - f.pts[0][i]), w2 = mix(f.pts[3], f.pts[0], 0.5).map((v, i) => v - f.pts[0][i]);
      const len = (q) => Math.hypot(q[0] * 306, q[1] * 180, q[2] * 400), r = Math.min(len(u), len(w2)) * 0.72;
      for (const [k, fill] of [[1, '#aab3ba'], [0.8, '#101418'], [0.3, '#505a63']])
        add(path(Array.from({ length: 28 }, (_, n) => { const a = (n / 28) * 2 * Math.PI; return mid.map((v, i) => v + (u[i] / len(u)) * r * k * Math.cos(a) + (w2[i] / len(w2)) * r * k * Math.sin(a)); })), fill);
    }
  };
  speaker([0, 0.92, 0.93], [0.17, 0.06, 0.055], 1, -1);
  for (const s of [-1, 1]) speaker([s * 0.78, 0.86, 0.4], [0.1, 0.1, 0.16], 1, -1);
  for (const s of [-1, 1]) { speaker([s * 0.5, 0.45, 0.96], [0.11, 0.16, 0.035], 2, -1); speaker([s * 0.5, -0.45, 0.96], [0.11, 0.16, 0.035], 2, -1); }
  for (const s of [-1, 1]) { speaker([s * 0.93, 0.02, 0.46], [0.06, 0.13, 0.14], 0, -s); speaker([s * 0.93, -0.66, 0.46], [0.06, 0.12, 0.14], 0, -s); }

  // Objets : ombre au sol, trajectoire, sphère.
  const ball = (p, r, c, dark, from) => {
    const [x, y] = P(p), [sx, sy] = P([p[0], p[1], 0]), k = 1 / (1 + (p[1] + 1) * 0.42), R = r * k;
    root.append(svg('ellipse', { cx: sx, cy: sy, rx: R * 0.9, ry: R * 0.24, fill: '#b8920a' }));
    if (from) { const [a, b] = P(from), [m, n] = P([(p[0] + from[0]) / 2, (p[1] + from[1]) / 2, Math.max(p[2], from[2]) + 0.16]); add(`M${a} ${b}Q${m} ${n} ${x} ${y}`, 'none', { stroke: c, 'stroke-width': 3.5 * k, 'stroke-dasharray': '1 9', 'stroke-linecap': 'round' }); }
    root.append(svg('circle', { cx: x, cy: y, r: R, fill: dark }), svg('circle', { cx: x - R * 0.1, cy: y - R * 0.12, r: R * 0.86, fill: c }), svg('circle', { cx: x - R * 0.36, cy: y - R * 0.4, r: R * 0.2, fill: '#fff', opacity: 0.75 }));
  };
  ball([0.34, 0.55, 0.66], 30, '#257de0', '#1a5dab', [-0.35, 0.8, 0.62]);
  ball([-0.56, 0.1, 0.3], 28, '#00b894', '#00836a', [-0.7, 0.75, 0.2]);

  // Auditeur, de dos.
  const [hx, hy] = P([0, -0.35, 0.36]);
  add(`M${hx - 78} 440C${hx - 78} ${hy + 74} ${hx - 46} ${hy + 58} ${hx - 17} ${hy + 50}V${hy + 20}H${hx + 17}V${hy + 50}C${hx + 46} ${hy + 58} ${hx + 78} ${hy + 74} ${hx + 78} 440Z`, '#101418');
  for (const s of [-1, 1]) root.append(svg('ellipse', { cx: hx + s * 34, cy: hy + 4, rx: 6, ry: 10, fill: '#101418' }));
  root.append(svg('ellipse', { cx: hx, cy: hy, rx: 33, ry: 40, fill: '#101418' }));
  ball([0.62, -0.5, 0.62], 34, '#f47230', '#b94d14', [0.2, 0.3, 0.86]);
}
