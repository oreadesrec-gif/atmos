// Règles de présentation : conformité, association binaurale, export. Sans DOM.
import { integrated } from './loudness.js';

const r1 = (v) => Math.round(v * 10) / 10;
export const fmt = (v, sign = false) => {
  if (v == null) return '–';
  if (!Number.isFinite(v)) return '−∞';
  const s = Math.abs(r1(v)).toFixed(1).replace('.', ',');
  return (r1(v) < 0 ? '−' : sign ? '+' : '') + s;
};
export const clock = (s) => {
  const t = Math.floor(s);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(t % 60).padStart(2, '0')}`;
};

// Comparaison à 0,1 dB près, comme l'affichage du Dolby Atmos Renderer.
export function verdict(m, target, tpMax) {
  if (!m) return null;
  if (!Number.isFinite(m.integrated)) return { ok: false, text: 'Aucun signal mesurable' };
  const over = r1(m.integrated) - target, tp = r1(m.truePeak) - tpMax;
  const issues = [];
  if (over > 0.001) issues.push(`Trop fort de ${fmt(over)} LU`);
  if (tp > 0.001) issues.push(`True peak dépassé de ${fmt(tp)} dB`);
  if (issues.length) return { ok: false, text: issues.join(' · '), gain: -r1(Math.max(over, tp)) };
  return { ok: true, text: over < -0.001 ? `Conforme, ${fmt(-over)} LU sous la cible` : 'Conforme, pile à la cible', gain: 0 };
}

const TAGS = /(^|[\s_.\-()[\]]+)(dolby|atmos|adm|bwf|bw64|master|binaural|binaurale?|bin|headphones?|casque|hp|re-?render(er|ed)?|2\.?0|5[._]1|stereo|apple([\s_-]?music)?|spatial(e|ise)?|logic|renderer|48k?|96k?|24b(it)?)(?=$|[\s_.\-()[\]]+)/gi;
export function titleKey(name) {
  let s = name.replace(/\.(wav|bwf|adm)$/i, '');
  for (let p = ''; p !== s;) { p = s; s = s.replace(TAGS, ' '); }
  return s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim();
}

const APPLE = /(^|[\s_.\-()])(apple|logic|spatial(e|ise)?)(?=$|[\s_.\-()])/i;
// Un downmix stéréo ou un de nos propres exports ne vaut pas mesure binaurale.
const OURS = /estim|partiel|-appli/i;
const NOT_BINAURAL = (n) => OURS.test(n) || /lo-?ro/i.test(n) || (/(^|[\s_.\-()])(2\.0|stereo)(?=$|[\s_.\-()])/i.test(n) && !/bin|casque|headphone/i.test(n));

// Associe chaque export stéréo/binaural au titre Atmos de même nom.
export function pair(items) {
  const done = items.filter((i) => i.result);
  const atmos = done.filter((i) => i.result.m51), stereo = done.filter((i) => !i.result.m51);
  const refs = new Map(), taken = new Set(), apple = new Map(), real51 = new Map();
  // Re-render 5.1 du Renderer : il fait foi à la place de notre rendu 5.1.
  for (const a of atmos) if (a.result.kind === 'adm') {
    const k = titleKey(a.name);
    const c = atmos.filter((x) => k && x.result.kind === 'channels' && x.result.layout === '5.1' && !taken.has(x.id) && !OURS.test(x.name) && titleKey(x.name) === k);
    if (c.length === 1) { real51.set(a.id, c[0]); taken.add(c[0].id); }
  }
  for (const a of atmos) if (!taken.has(a.id) && a.ref && a.ref !== 'none') {
    const s = stereo.find((x) => x.id === a.ref);
    if (s) { refs.set(a.id, s); taken.add(s.id); }
  }
  for (const a of atmos) if (!taken.has(a.id) && !a.ref) {
    const k = titleKey(a.name);
    const same = stereo.filter((x) => k && !taken.has(x.id) && !NOT_BINAURAL(x.name) && titleKey(x.name) === k);
    const c = same.filter((x) => !APPLE.test(x.name));
    if (c.length === 1) { refs.set(a.id, c[0]); taken.add(c[0].id); }
  }
  // Export du moteur d'Apple : tenu à part, il ne remplace ni ne calibre le binaural de Dolby.
  for (const a of atmos) if (!taken.has(a.id)) {
    const k = titleKey(a.name), x = stereo.find((s) => !taken.has(s.id) && APPLE.test(s.name) && !NOT_BINAURAL(s.name) && k && titleKey(s.name) === k);
    if (x) { apple.set(a.id, x); taken.add(x.id); }
  }
  return { refs, taken, apple, real51 };
}

export const fiveOf = (item, real51) => real51.get(item.id)?.result.m51 ?? item.result.m51;

// Écart 5.1 entre l'appli et le Renderer (appli moins Renderer), sur les titres qui ont les deux.
export function check51(items, real51) {
  const d = items.filter((i) => real51.has(i.id)).map((i) => i.result.m51.integrated - real51.get(i.id).result.m51.integrated).filter(Number.isFinite);
  return d.length ? { count: d.length, min: Math.min(...d), max: Math.max(...d) } : null;
}

export function binauralOf(item, refs, offset) {
  const ref = refs.get(item.id);
  if (ref) return { ...ref.result.binaural, source: 'measured', from: ref.name, shift: 0 };
  const b = item.result.binaural;
  if (!b.simulated) return { ...b, source: 'measured', from: null, shift: 0 };
  const m = { ...b, source: 'estimated', shift: offset };
  for (const k of ['integrated', 'maxM', 'maxS', 'truePeak']) m[k] += offset;
  m.peaks = b.peaks.map((p) => ({ ...p, db: p.db + offset }));
  return m;
}

// Écart médian entre les binauraux réels et l'estimation : décalage à appliquer.
export function calibration(items, refs) {
  const d = [];
  for (const i of items) {
    const ref = refs.get(i.id);
    if (!ref) continue;
    const v = ref.result.binaural.integrated - i.result.binaural.integrated;
    if (Number.isFinite(v)) d.push(v);
  }
  if (!d.length) return null;
  d.sort((a, b) => a - b);
  const m = d.length >> 1;
  return { offset: r1(d.length % 2 ? d[m] : (d[m - 1] + d[m]) / 2), count: d.length, spread: r1(d[d.length - 1] - d[0]) };
}

export function album(items, refs, offset) {
  const { taken, real51 } = pair(items);
  const a = items.filter((i) => i.result?.m51 && !taken.has(i.id));
  if (!a.length) return null;
  const five = (i) => fiveOf(i, real51);
  const bin = a.map((i) => binauralOf(i, refs, offset));
  const pool = (list) => integrated(list);
  const loudest = a.reduce((x, y) => (five(y).integrated > five(x).integrated ? y : x));
  return {
    m51: pool(a.map((i) => five(i).hops)),
    binaural: pool(bin.map((b) => b.hops.map((e) => e * 10 ** (b.shift / 10)))),
    estimated: bin.some((b) => b.source === 'estimated'), loudest, loudest51: five(loudest).integrated,
    truePeak: Math.max(...a.map((i) => five(i).truePeak)), count: a.length,
  };
}

export const MODES = { standard: 'Standard (Lo/Ro)', direct: 'Direct render', balance: 'Direct render avec room balance', plii: 'Dolby Pro Logic IIx' };

// Modes binauraux écrits dans le master (bloc dbmd), source par source. Une source sans
// indication est traitée en Mid, comme le fait Dolby. Null si ce n'est pas un ADM.
export function binauralModes(r) {
  if (r.kind !== 'adm' || !r.sources) return null;
  const src = r.sources.filter((s) => !s.lfe), name = (s) => (s.kind === 'bed' ? `bed ${s.label}` : s.name);
  const groups = [['off', 'Off'], ['near', 'Near'], ['mid', 'Mid'], ['far', 'Far'], [null, 'non indiqué, traité en Mid']]
    .map(([mode, label]) => ({ label, names: src.filter((s) => (s.binaural ?? null) === mode).map(name) })).filter((g) => g.names.length);
  return { groups, text: groups.map((g) => `${g.names.length} ${g.label}`).join(', ') };
}

export function table(items, refs, { target, tpMax, offset }) {
  const rows = [['Fichier', 'Durée', 'Downmix 5.1', 'Origine 5.1', '5.1 intégrée (LKFS)', '5.1 true peak (dBTP)', '5.1 LRA (LU)', '5.1 court terme max', '5.1 momentanée max',
    '7.1.4 intégrée (LKFS)', '7.1.4 true peak (dBTP)', 'Binaural intégrée (LKFS)', 'Binaural true peak (dBTP)', 'Binaural LRA (LU)', 'Origine binaural', 'Modes binauraux du fichier', 'Binaural Apple intégrée (LKFS)', 'Binaural Apple true peak (dBTP)', `Verdict (cible ${fmt(target)} LKFS, ${fmt(tpMax)} dBTP)`]];
  const n = (v) => (v == null ? '' : Number.isFinite(v) ? v.toFixed(1).replace('.', ',') : '-inf');
  const { taken, apple, real51 } = pair(items);
  for (const i of items) {
    if (i.error) { rows.push([i.name, ...Array(17).fill(''), `Erreur : ${i.error}`]); continue; }
    if (!i.result || taken.has(i.id)) continue;
    const { m714, mode51, duration } = i.result, m51 = fiveOf(i, real51), b = binauralOf(i, refs, offset);
    rows.push([i.name, clock(duration), mode51 ? MODES[mode51] : '', !m51 ? '' : real51.has(i.id) ? `Renderer (${real51.get(i.id).name})` : 'calculé', n(m51?.integrated), n(m51?.truePeak), n(m51?.lra), n(m51?.maxS), n(m51?.maxM),
      n(m714?.integrated), n(m714?.truePeak), n(b.integrated), n(b.truePeak), n(b.lra),
      b.source === 'measured' ? (b.from ? `mesuré (${b.from})` : 'mesuré') : `estimé${offset ? ` (calibré ${fmt(offset, true)} dB)` : ''}`, binauralModes(i.result)?.text ?? '', n(apple.get(i.id)?.result.binaural.integrated), n(apple.get(i.id)?.result.binaural.truePeak), verdict(m51, target, tpMax)?.text ?? '']);
  }
  return rows;
}
// Séparateur « ; » et virgule décimale : s'ouvre tel quel dans Excel en français.
// Un nom commençant par = + - @ est neutralisé pour ne pas devenir une formule.
export const toCsv = (rows) => '\ufeff' + rows.map((r) => r.map((c, k) => {
  const s = k === 0 && /^[=+\-@]/.test(c) ? `'${c}` : String(c);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(';')).join('\r\n');
export const toTsv = (rows) => rows.map((r) => r.map((c) => String(c).replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
