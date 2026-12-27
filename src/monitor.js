// Dessin du moniteur : vue de dessus, vue de face et niveaux de sortie.
import { LAYOUTS } from './panner.js';

const BED = '#338ced', OBJ = '#f47230', DIM = '#3a4147', INK = '#c3c9cd', HOT = '#ff8785';
const SPK = LAYOUTS['7.1.4'].pos;
const db = (v) => (v > 1e-6 ? 20 * Math.log10(v) : -120);

function surface(canvas) {
  const r = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== Math.round(W * r) || canvas.height !== Math.round(H * r)) { canvas.width = Math.round(W * r); canvas.height = Math.round(H * r); }
  const g = canvas.getContext('2d');
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, W, H);
  g.font = '12px "Inter Tight",Inter,system-ui,sans-serif';
  g.textBaseline = 'middle'; g.textAlign = 'center';
  return [g, W, H];
}

// `vertical` : 1 = vue de dessus (y vers l'avant), 2 = vue de face (z vers le plafond).
export function drawRoom(canvas, vertical, sources, view, audible) {
  const [g, W, H] = surface(canvas), m = 32;
  const px = (x) => m + ((x + 1) / 2) * (W - 2 * m);
  const py = (v) => (vertical === 1 ? m + ((1 - v) / 2) * (H - 2 * m) : H - m - Math.max(0, v) * (H - 2 * m));
  g.strokeStyle = DIM; g.lineWidth = 1;
  g.strokeRect(m, m, W - 2 * m, H - 2 * m);
  g.fillStyle = DIM;
  for (const p of SPK) g.fillRect(px(p[0]) - 4, py(p[vertical]) - 4, 8, 8);
  g.fillStyle = INK;
  g.fillText(vertical === 1 ? 'Avant' : 'Plafond', W / 2, 8);
  g.fillText(vertical === 1 ? 'Arrière' : 'Sol', W / 2, H - 7);
  const hits = [];
  if (!view?.sources.length) return hits;
  const few = sources.length <= 40;
  const order = sources.map((s, i) => i).filter((i) => !sources[i].lfe).sort((a, b) => view.sources[a * 4 + 3] - view.sources[b * 4 + 3]);
  for (const i of order) {
    const s = sources[i], o = i * 4, lv = Math.max(0, (db(view.sources[o + 3]) + 60) / 60);
    const x = px(view.sources[o]), y = py(view.sources[o + vertical]), r = 5 + 9 * lv;
    g.globalAlpha = audible(i) ? 0.35 + 0.65 * lv : 0.15;
    g.fillStyle = s.kind === 'bed' ? BED : OBJ;
    g.beginPath();
    if (s.kind === 'bed') g.rect(x - r, y - r, 2 * r, 2 * r); else g.arc(x, y, r, 0, 7);
    g.fill();
    if (s.kind !== 'bed' && few && audible(i)) { g.globalAlpha = 1; g.fillStyle = '#fff'; g.fillText(String(s.track + 1), x, y - r - 8); }
    hits.push({ i, x, y, r: Math.max(12, r) });
  }
  g.globalAlpha = 1;
  return hits;
}

const held = new WeakMap();
export function drawMeters(canvas, names, view, gain) {
  const [g, W, H] = surface(canvas), bot = 22, top = 8, l = 30, n = names.length;
  const y = (d) => top + ((3 - Math.max(-60, Math.min(3, d))) / 63) * (H - top - bot);
  g.textAlign = 'right';
  for (const d of [0, -12, -24, -36, -48]) { g.fillStyle = INK; g.fillText(d ? `−${-d}` : '0', l - 6, y(d)); g.fillStyle = DIM; g.fillRect(l, y(d), W - l, 1); }
  g.textAlign = 'center';
  let h = held.get(canvas);
  if (!h || h.names !== names) held.set(canvas, (h = { names, v: names.map(() => -120) }));
  const w = (W - l) / n, bar = Math.min(26, w - 4);
  names.forEach((name, i) => {
    const d = view?.out.length > i ? db(view.out[i] * gain) : -120;
    h.v[i] = Math.max(d, h.v[i] - 0.6); // retombée douce
    const x = l + w * i + (w - bar) / 2;
    g.fillStyle = h.v[i] > 0 ? HOT : '#00b894';
    g.fillRect(x, y(h.v[i]), bar, H - bot - y(h.v[i]));
    g.fillStyle = INK; g.fillText(name, x + bar / 2, H - 9);
  });
}
