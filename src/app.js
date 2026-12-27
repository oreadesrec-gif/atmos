import { sliding, toLufs } from './loudness.js';
import { Player } from './player.js';
import { FORMATS } from './formats.js';
import { drawRoom, drawMeters } from './monitor.js';
import { fmt, clock, verdict, pair, binauralOf, fiveOf, check51, album, table, binauralModes, toCsv, toTsv, MODES } from './report.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
// Tout texte passe par textContent : les noms de fichiers et de pistes ne sont jamais du HTML.
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n && k !== 'style' && !k.startsWith('aria-') ? (n[k] = v) : n.setAttribute(k, v);
  n.append(...kids.filter((k) => k != null));
  return n;
}
function svg(tag, props = {}, text) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}
const icon = (d) => { const s = svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }); s.append(svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); return s; };
const CHECK = 'M3 8.5l3.2 3.2L13 5', CROSS = 'M4 4l8 8M12 4l-8 8', DOWN = 'M3 6l5 5 5-5', PLAY = 'M5 3.2v9.6L12.6 8z', PAUSE = 'M5.5 3.5v9M10.5 3.5v9';

// --- État -----------------------------------------------------------------
const DEFAULTS = { target: -18, tpMax: -1, mode51: 'auto', offset: 0 };
const settings = { ...DEFAULTS, match: false, monitor: false, profile: null };
try { Object.assign(settings, JSON.parse(localStorage.getItem('atmos-loudness') ?? '{}')); } catch { /* stockage indisponible */ }
const items = [];
let nextId = 1;

// --- Workers --------------------------------------------------------------
const WORKER_URL = URL.createObjectURL(new Blob([__WORKER__], { type: 'text/javascript' }));
const POOL = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
let running = 0;

function pump() {
  while (running < POOL) {
    const it = items.find((i) => i.status === 'queued');
    if (!it) return;
    running++;
    it.status = 'running'; it.progress = 0;
    const w = (it.worker = new Worker(WORKER_URL));
    const end = () => { w.terminate(); if (it.worker === w) it.worker = null; running--; render(); pump(); };
    w.onmessage = ({ data }) => {
      if (data.progress != null) { it.progress = data.progress; const p = document.querySelector(`#i${it.id} progress`); if (p) p.value = data.progress; return; }
      if (data.error) { it.status = 'error'; it.error = data.error; } else { it.status = 'done'; it.result = data.result; }
      end();
      if (!items.some((i) => i.status === 'queued' || i.status === 'running')) say(`Analyse terminée : ${items.filter((i) => i.result).length} fichier(s) mesuré(s).`);
    };
    w.onerror = (e) => { it.status = 'error'; it.error = `Analyse interrompue (${e.message || 'mémoire insuffisante ?'}).`; end(); };
    it.stop = end;
    w.postMessage({ file: it.file, mode51: settings.mode51, profile: settings.profile });
    render();
  }
}
let notice = '';
const say = (t) => { $('live').textContent = [t, notice].filter(Boolean).join(' '); };

function addFiles(files) {
  let skipped = 0, dup = 0;
  for (const f of files) {
    if (!/\.(wav|bwf|adm|bw64)$/i.test(f.name) || f.name.startsWith('._')) { skipped++; continue; }
    if (items.some((i) => i.name === f.name && i.file.size === f.size && i.file.lastModified === f.lastModified)) { dup++; continue; }
    items.push({ id: nextId++, file: f, name: f.name, status: 'queued', ref: null, open: false });
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
  notice = [skipped && `${skipped} fichier(s) ignoré(s) : seuls les WAV, BWF et ADM BWF sont lus.`, dup && `${dup} déjà présent(s).`].filter(Boolean).join(' ');
  say('');
  render(); pump();
}
function remove(it) {
  if (player.item === it) player.close();
  items.splice(items.indexOf(it), 1);
  if (it.worker) it.stop(); else render();
}

// --- Rendu ----------------------------------------------------------------
const SERIES = [['m51', '5.1'], ['m714', '7.1.4'], ['bin', 'Binaural']];

function render() {
  const focus = document.activeElement?.id;
  const { refs, taken, real51 } = pair(items);
  const { target, tpMax, offset } = settings;
  $('drop').classList.toggle('empty', !items.length);
  $('results').hidden = !items.length;
  const shown = items.filter((i) => !taken.has(i.id));

  const gap = check51(items, real51), g = $('gap');
  g.hidden = !gap;
  if (gap) {
    const same = fmt(gap.min, true) === fmt(gap.max, true), titles = `${gap.count} titre${gap.count > 1 ? 's' : ''}`;
    g.textContent = Math.max(Math.abs(gap.min), Math.abs(gap.max)) < 0.15
      ? `Contrôle 5.1 : l’appli donne la même loudness que le Renderer à 0,1 dB près (${titles}).`
      : `Contrôle 5.1 : l’appli mesure ${same ? fmt(gap.min, true) : `${fmt(gap.min, true)} à ${fmt(gap.max, true)}`} dB par rapport au Renderer (${titles}). Les titres sans export 5.1 peuvent avoir un écart du même ordre.`;
  }

  showLearning(items, refs, real51);

  const al = album(items, refs, offset), box = $('album');
  box.hidden = !al || al.count < 2;
  if (!box.hidden) {
    const passing = shown.filter((i) => i.result?.m51 && verdict(fiveOf(i, real51), target, tpMax).ok).length;
    const cell = (label, value, unit) => el('div', {}, el('small', {}, label), el('b', {}, value, unit ? el('i', {}, unit) : null));
    box.replaceChildren(
      cell(`Titres conformes à ${fmt(target)} LKFS`, `${passing} / ${al.count}`),
      cell('Album en 5.1', fmt(al.m51), 'LKFS'),
      cell(al.estimated ? 'Album en binaural, estimé' : 'Album en binaural', fmt(al.binaural), 'LKFS'),
      cell(`Titre le plus fort : ${fmt(al.loudest51)} LKFS en 5.1`, al.loudest.name));
  }

  $('legend').replaceChildren(...SERIES.map(([k, n]) => el('span', { className: 'key', style: `--c:var(--${k})` }, n)),
    el('span', { className: 'key hollow', style: '--c:var(--bin)' }, 'Binaural estimé'), el('span', {}, 'Trait vertical : cible'));

  const ms = shown.filter((i) => i.result).map((i) => measures(i, refs, offset));
  const vals = ms.flatMap((m) => m.list.map((x) => x.m.integrated)).filter(Number.isFinite);
  const range = [Math.floor(Math.min(target - 4, ...vals) - 1), Math.ceil(Math.max(target + 4, ...vals) + 1)];
  $('list').replaceChildren(...shown.map((i) => card(i, refs, range, taken)));
  document.querySelectorAll('.scale,.plot').forEach((s) => s.draw());
  syncPlayer();
  if (focus && document.activeElement?.id !== focus) $(focus)?.focus({ preventScroll: true });
}

function measures(it, refs, offset) {
  const r = it.result, b = binauralOf(it, refs, offset);
  return { b, list: [{ k: 'm51', n: '5.1', m: fiveOf(it, pair(items).real51) }, { k: 'm714', n: '7.1.4', m: r.m714 }, { k: 'bin', n: 'Binaural', m: b, est: b.source === 'estimated' }].filter((x) => x.m) };
}

function card(it, refs, range, taken) {
  const { target, tpMax, offset } = settings;
  const box = el('article', { className: 'item', id: `i${it.id}` });
  const id = el('div', { className: 'id' }, el('div', { className: 'name' }, it.name));
  if (!it.result) {
    const busy = it.status !== 'error';
    const kill = el('button', { className: 'open', type: 'button', id: `x${it.id}`, 'aria-label': `Retirer ${it.name}`, onclick: () => remove(it) }, icon(CROSS));
    id.append(el('div', { className: `state${busy ? '' : ' ko'}` }, busy ? null : icon(CROSS), busy ? (it.status === 'queued' ? 'En attente' : 'Analyse en cours') : it.error));
    box.append(el('div', { className: 'row wait' }, id, el('div', { className: 'wide' }, it.status === 'running' ? el('progress', { max: 1, value: it.progress, 'aria-label': `Progression de ${it.name}` }) : null), kill));
    return box;
  }
  const { list, b } = measures(it, refs, offset);
  const v = verdict(list[0].k === 'm51' ? list[0].m : null, target, tpMax);
  const st = v ? [`state ${v.ok ? 'ok' : 'ko'}`, icon(v.ok ? CHECK : CROSS), v.text] : ['state', null, 'Fichier stéréo ou binaural, mesuré tel quel'];
  id.append(el('div', { className: st[0] }, st[1], el('span', {}, st[2])));
  const toggle = () => { it.open = !it.open; render(); };
  const num = (k, label) => {
    const x = list.find((y) => y.k === k);
    const s = el('small', { className: `key${x?.est ? ' hollow' : ''}`, style: `--c:var(--${k})` }, x?.est ? 'Bin. estimé' : label);
    return el('div', { className: 'num' }, s, el('div', {}, el('b', {}, fmt(x?.m.integrated))), el('small', {}, x ? `${fmt(x.m.truePeak)} dBTP` : 'sans objet'));
  };
  const btn = el('button', { className: 'open', type: 'button', id: `o${it.id}`, 'aria-expanded': String(it.open), 'aria-label': `Détails de ${it.name}` }, icon(DOWN));
  const play = el('button', { className: 'open play', type: 'button', id: `p${it.id}`, onclick: (e) => { e.stopPropagation(); listen(it); } });
  play.dataset.play = it.id;
  box.append(el('div', { className: 'row', onclick: toggle }, id, scale(list, target, range), num('m51', '5.1'), num('m714', '7.1.4'), num('bin', 'Binaural'), play, btn));
  if (it.open) box.append(details(it, list, b, refs, taken));
  return box;
}

// Position des trois mesures sur une échelle LKFS commune à tous les titres.
function scale(list, target, [lo, hi]) {
  const s = svg('svg', { class: 'scale', role: 'img', 'aria-label': list.map((x) => `${x.n} ${fmt(x.m.integrated)} LKFS`).join(', ') });
  s.draw = () => {
    const W = s.clientWidth || 300, x = (v) => 8 + ((v - lo) / (hi - lo)) * (W - 16), y = 20;
    s.replaceChildren(svg('line', { x1: 8, x2: W - 8, y1: y, y2: y, stroke: 'var(--line)', 'stroke-width': 2 }));
    const step = (hi - lo) * 34 > W ? ((hi - lo) * 17 > W ? 6 : 3) : 2;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step)
      if (Math.abs(x(v) - x(target)) > 24) s.append(svg('text', { x: x(v), y: 46, 'text-anchor': 'middle' }, fmt(v).replace(',0', '')));
    s.append(svg('line', { x1: x(target), x2: x(target), y1: 4, y2: 34, stroke: 'var(--ink)', 'stroke-width': 2 }));
    s.append(svg('text', { x: x(target), y: 46, 'text-anchor': 'middle', style: 'fill:var(--ink);font-weight:600' }, fmt(target).replace(',0', '')));
    for (const p of [...list].reverse()) if (Number.isFinite(p.m.integrated))
      s.append(svg('circle', { cx: x(p.m.integrated), cy: y, r: 7, fill: p.est ? 'var(--panel)' : `var(--${p.k})`, stroke: p.est ? `var(--${p.k})` : 'var(--panel)', 'stroke-width': p.est ? 3 : 2 }));
  };
  return s;
}

function details(it, list, b, refs, taken) {
  const r = it.result, m = r.meta;
  const head = el('div', { className: 'sub' }, el('h3', {}, 'Loudness court terme'), el('span', {}, 'fenêtre de 3 s, en LKFS'),
    ...list.map((x) => el('span', { className: 'key ln', style: `--c:var(--${x.k})` }, x.est ? 'Binaural estimé' : x.n)),
    el('span', { className: 'key dash' }, `Cible ${fmt(settings.target)}`));

  const ap = pair(items).apple.get(it.id);
  const five = pair(items).real51.get(it.id);
  const rowsOf = [five && { n: '5.1 calculé par l’appli', m: r.m51 }, ap && { n: 'Binaural Apple', m: ap.result.binaural }].filter(Boolean);
  rowsOf.unshift(...list.map((x) => (five && x.k === 'm51' ? { ...x, n: '5.1 du Renderer' } : x)));
  const measure = el('table', {}, el('thead', {}, el('tr', {}, ...['Mesure', 'Intégrée', 'LRA', 'Court terme max', 'Momentanée max', 'True peak', 'Canal et instant'].map((t) => el('th', { scope: 'col' }, t)))),
    el('tbody', {}, ...rowsOf.map((x) => el('tr', {}, el('th', { scope: 'row' }, x.est ? 'Binaural estimé' : x.n), ...[fmt(x.m.integrated), fmt(x.m.lra), fmt(x.m.maxS), fmt(x.m.maxM), fmt(x.m.truePeak),
      Number.isFinite(x.m.truePeak) ? `${x.m.truePeakChannel} à ${clock(x.m.truePeakAt)}` : '–'].map((t) => el('td', {}, t))))));
  const tpSrc = list[0], peaks = el('table', {}, el('thead', {}, el('tr', {}, ...tpSrc.m.peaks.map((p) => el('th', { scope: 'col' }, p.name)))), el('tbody', {}, el('tr', {}, ...tpSrc.m.peaks.map((p) => el('td', {}, fmt(p.db))))));

  const info = [['Format', `${r.layout === 'Atmos' ? 'ADM BWF Dolby Atmos' : `WAV ${r.layout}`}, ${r.channels} canaux, ${r.sampleRate / 1000} kHz, ${r.bits} bits`.replace('.', r.layout.includes('.') ? '.' : ',')], ['Durée', clock(r.duration)]];
  const v = verdict(r.m51 && list[0].m, settings.target, settings.tpMax);
  if (v?.gain) info.push(['Correction', `Baisser le mix de ${fmt(-v.gain)} dB pour respecter la cible et le true peak`]);
  if (m?.programme) info.push(['Programme', m.programme]);
  if (r.kind === 'adm') info.push(['Contenu', `${m.bedChannels} canaux de bed, ${m.objects} objet${m.objects > 1 ? 's' : ''}`]);
  if (m?.tool) info.push(['Créé avec', m.tool]);
  if (r.mode51) info.push(['Downmix 5.1', `${MODES[r.mode51]}${settings.mode51 !== 'auto' ? ' (imposé)' : m?.downmix51 ? ' (lu dans le fichier)' : ' (par défaut)'}`]);
  if (five) info.push(['Source 5.1', five.name]);
  const t = m?.trim51;
  if (r.kind === 'adm' && (!t || t.auto)) info.push(['Trims 5.1', 'automatiques, −3 dB sur surrounds et plafonds']);
  if (t && !t.auto) info.push(['Trims 5.1', `centre ${fmt(t.center, true)}, surround ${fmt(t.surround, true)}, plafond ${fmt(t.height, true)} dB`]);
  const modes = binauralModes(r);
  if (modes) info.push(['Modes binauraux du fichier', modes.groups.length === 1 ? modes.text : el('details', { className: 'modes' }, el('summary', {}, modes.text), ...modes.groups.map((g) => el('p', {}, el('b', {}, `${g.label} : `), g.names.join(', '))))]);
  const dl = el('dl', {}, ...info.flatMap(([k, x]) => [el('dt', {}, k), el('dd', {}, x)]));
  if (r.m51) {
    const mine = refs.get(it.id);
    const free = items.filter((i) => i.result && !i.result.m51 && (i === mine || !taken.has(i.id)));
    const sel = el('select', { id: `r${it.id}`, onchange: (e) => { it.ref = e.target.value === 'none' ? 'none' : +e.target.value; it.listen = null; render(); if (player.item === it) retune(); } },
      el('option', { value: 'none' }, 'Estimation'), ...free.map((i) => el('option', { value: i.id }, i.name)));
    sel.value = mine ? mine.id : 'none';
    dl.append(el('dt', {}, el('label', { htmlFor: `r${it.id}` }, 'Source binaurale')), el('dd', {}, free.length ? sel : 'Estimation. Déposez l’export binaural du Renderer pour la vraie valeur.'));
  }
  const warns = [...r.warnings, ...(refs.get(it.id)?.result.warnings ?? [])];
  const ref = refs.get(it.id);
  if (ref && Math.abs(ref.result.duration - r.duration) > 1) warns.push(`L’export binaural associé dure ${clock(ref.result.duration)}, le master ${clock(r.duration)} : vérifiez qu’il s’agit du même titre.`);

  return el('div', { className: 'more' }, head, plot(it, list, b, r.duration),
    el('div', { className: 'cols' },
      el('div', {}, el('div', { className: 'scroll' }, measure), el('div', { className: 'sub', style: 'margin-top:18px' }, el('h3', {}, `True peak par canal, ${tpSrc.n}`), el('span', {}, 'en dBTP')), el('div', { className: 'scroll' }, peaks)),
      el('div', {}, el('h3', {}, 'Fichier'), dl)),
    warns.length ? el('ul', { className: 'warn' }, ...warns.map((w) => el('li', {}, w))) : null,
    el('div', { className: 'foot' }, el('button', { type: 'button', id: `d${it.id}`, onclick: () => remove(it) }, 'Retirer ce titre')));
}

function plot(it, list, b, duration) {
  const lines = list.map((x) => ({ ...x, st: sliding(x.m.hops, 30).map((e) => toLufs(e) + (x.k === 'bin' ? b.shift : 0)) }));
  const s = svg('svg', { class: 'plot', role: 'img', 'aria-label': 'Loudness court terme au fil du titre ; les valeurs maximales sont dans le tableau ci-dessous' });
  const { target } = settings;
  const n = lines[0].st.length;
  let geo = null;
  s.draw = () => {
    const W = s.clientWidth || 600, H = 230, l = 40, r = 10, top = 10, bot = 26;
    s.replaceChildren();
    if (n < 2) { s.append(svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, 'Titre de moins de 3 s : pas de courbe.')); return; }
    let hi = target + 3;
    for (const x of lines) for (const v of x.st) if (v > hi) hi = v;
    hi = Math.ceil((hi + 1) / 6) * 6;
    const lo = hi - 30;
    const X = (i) => l + (i / (n - 1)) * (W - l - r), Y = (v) => top + ((hi - Math.max(lo, Math.min(hi, v))) / (hi - lo)) * (H - top - bot);
    for (let v = lo; v <= hi; v += 6) s.append(svg('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v), stroke: v === lo ? 'var(--axis)' : 'var(--line)' }), svg('text', { x: l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, fmt(v).replace(',0', '')));
    const steps = [5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600], dt = steps.find((q) => (duration / q) * 60 < W) ?? 3600;
    for (let t = 0; t <= duration - 3; t += dt) s.append(svg('text', { x: X(t * 10), y: H - 6, 'text-anchor': t ? 'middle' : 'start' }, clock(t)));
    // Un point par pixel, en gardant le maximum de chaque colonne.
    const cols = Math.min(n, Math.floor(W - l - r));
    for (const x of [...lines].reverse()) {
      let d = '';
      for (let c = 0; c < cols; c++) {
        const a = Math.floor((c * n) / cols), z = Math.max(a + 1, Math.floor(((c + 1) * n) / cols));
        let v = -Infinity;
        for (let i = a; i < z; i++) if (x.st[i] > v) v = x.st[i];
        d += `${c ? 'L' : 'M'}${X((a + z - 1) / 2).toFixed(1)} ${Y(v).toFixed(1)}`;
      }
      s.append(svg('path', { d, fill: 'none', stroke: `var(--${x.k})`, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    }
    s.append(svg('line', { x1: l, x2: W - r, y1: Y(target), y2: Y(target), stroke: 'var(--ink)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }));
    const hair = svg('line', { y1: top, y2: H - bot, stroke: 'var(--ink)', visibility: 'hidden' });
    const head = svg('line', { y1: top, y2: H - bot, stroke: 'var(--bad)', 'stroke-width': 2, visibility: 'hidden' });
    s.append(head, hair);
    geo = { W, l, r, hair, X };
    s.playhead = (t) => {
      const x = X(Math.min(n - 1, t * 10));
      head.setAttribute('x1', x); head.setAttribute('x2', x); head.setAttribute('visibility', 'visible');
    };
    if (player.item === it) s.playhead(player.position);
  };
  s.onpointermove = (e) => {
    if (!geo) return;
    const box = s.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - box.left - geo.l) / (geo.W - geo.l - geo.r)) * (n - 1))));
    for (const a of ['x1', 'x2']) geo.hair.setAttribute(a, geo.X(i));
    geo.hair.setAttribute('visibility', 'visible');
    const tip = $('tip');
    tip.replaceChildren(el('p', {}, `${clock(i / 10)} – ${clock(i / 10 + 3)}`), ...lines.map((x) => el('div', { style: `--c:var(--${x.k})` }, el('b', {}, fmt(x.st[i])), x.est ? 'Binaural estimé' : x.n)));
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = `${e.clientX + 16 + w > innerWidth ? Math.max(4, e.clientX - w - 12) : e.clientX + 16}px`;
    tip.style.top = `${Math.max(4, e.clientY - tip.offsetHeight - 10)}px`;
  };
  s.dataset.plot = it.id;
  // Cliquer sur la courbe lance l'écoute à cet endroit.
  s.onclick = (e) => {
    if (!geo) return;
    const t = (Math.max(0, Math.min(1, (e.clientX - s.getBoundingClientRect().left - geo.l) / (geo.W - geo.l - geo.r))) * (n - 1)) / 10;
    if (player.item === it) { player.playing = true; player.seek(t); } else start(it, t);
  };
  s.onpointerleave = () => { geo?.hair.setAttribute('visibility', 'hidden'); $('tip').hidden = true; };
  return s;
}

// --- Écoute et moniteur ----------------------------------------------------
const player = new Player(WORKER_URL, () => syncPlayer(), (m) => say(`Écoute impossible : ${m}`));
const engineOf = (name) => (/apple|logic|spatial/i.test(name) ? 'Apple' : 'Dolby');

// Tout ce qui peut s'écouter pour un titre : exports réels, estimation, enceintes.
function versions(it) {
  const { refs, apple } = pair(items), r = it.result;
  const file = (x, engine) => ({ key: `f${x.id}`, id: x.id, file: x.file, r: x.result, mode: 'bin', label: `Binaural ${engine}, export réel`, lufs: x.result.binaural.integrated, shift: 0, real: x.name });
  if (!r.m51) return [{ key: 'bin', id: it.id, file: it.file, r, mode: 'bin', label: 'Fichier tel quel', lufs: r.binaural.integrated, shift: 0, real: it.name }];
  const own = (mode, label, extra = {}) => ({ key: mode, id: it.id, file: it.file, r, mode, label, shift: 0, ...extra });
  const ref = refs.get(it.id), ap = apple.get(it.id);
  return [ref && file(ref, engineOf(ref.name)), ap && file(ap, 'Apple'),
    own('bin', 'Binaural estimé', { lufs: r.binaural.integrated + settings.offset, shift: settings.offset }),
    own('2.0', 'Stéréo Lo/Ro'), own('5.1', 'Enceintes 5.1'), r.m714 && own('7.1.4', 'Enceintes 7.1.4')].filter(Boolean);
}
const chosen = (it, list = versions(it)) => list.find((v) => v.key === it.listen) ?? list[0];
const audible = (it, i) => (it.solo?.size ? it.solo.has(i) : !it.mute?.has(i));
const mutedOf = (it) => it.result.sources.map((_, i) => !audible(it, i));

function spec(it) {
  const list = versions(it), v = chosen(it, list);
  let gain = v.shift;
  if (settings.match && v.lufs != null) { // ramené à la version binaurale la moins forte
    const all = list.map((x) => x.lufs).filter(Number.isFinite);
    if (all.length > 1 && Number.isFinite(v.lufs)) gain += Math.min(...all) - v.lufs;
  }
  return { id: v.id, file: v.file, mode: v.mode, mode51: settings.mode51, profile: settings.profile, muted: v.real ? [] : mutedOf(it), gain: 10 ** (gain / 20),
    channels: FORMATS[v.mode].length, sampleRate: v.r.sampleRate, duration: v.r.duration };
}

function start(it, at = 0, play = true) {
  const s = spec(it);
  try { player.load(it, s, Math.min(at, s.duration), play); } catch (e) { say(`Écoute impossible : ${e.message}`); }
  syncPlayer();
}
function listen(it) { if (player.item === it) player.toggle(); else start(it); }
function retune() { // un réglage d'écoute a changé
  const it = player.item;
  if (!it) return;
  try { player.change(spec(it)); } catch (e) { say(`Écoute impossible : ${e.message}`); }
  syncPlayer();
}

function syncPlayer() {
  const { item, playing } = player;
  $('player').hidden = !item;
  for (const b of document.querySelectorAll('[data-play]')) {
    const on = playing && +b.dataset.play === item?.id;
    b.replaceChildren(icon(on ? PAUSE : PLAY));
    b.setAttribute('aria-label', `${on ? 'Mettre en pause' : 'Écouter'} ${items.find((i) => i.id === +b.dataset.play)?.name ?? ''}`);
  }
  if (!item) { document.querySelectorAll('.plot').forEach((s) => s.draw()); return; }
  $('pp').replaceChildren(icon(playing ? PAUSE : PLAY));
  $('pp').setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  $('ptitle').textContent = item.name;
  $('pseek').max = player.duration;
  if (!item.result) { tick(); return; } // nouvelle analyse en cours
  const list = versions(item), v = chosen(item, list), max = player.maxChannels;
  $('pmode').replaceChildren(...list.map((x) => {
    const n = FORMATS[x.mode].length, no = n > max;
    return el('option', { value: x.key, disabled: no }, no ? `${x.label} (sortie ${n} canaux requise)` : x.label);
  }));
  $('pmode').value = v.key;
  $('matchbox').hidden = list.filter((x) => x.lufs != null).length < 2;
  $('match').checked = !!settings.match;
  player.setGain(spec(item).gain);
  syncMonitor(item, v);
  tick();
}

function syncMonitor(it, v) {
  const open = !!settings.monitor;
  $('monitor').hidden = !open;
  $('pmon').setAttribute('aria-expanded', String(open));
  if (!open) return;
  const src = it.result.sources, live = !v.real;
  $('rooms').hidden = $('mixer').hidden = !live;
  $('fixed').hidden = live;
  $('fixed').textContent = `${v.real} : ce rendu est déjà fait par son moteur. Pour isoler ou couper des sources, écoutez « Binaural estimé ».`;
  if (!live) return;
  const some = src.some((_, i) => !audible(it, i));
  const group = (kind) => src.map((s, i) => i).filter((i) => src[i].kind === kind);
  for (const [id, kind] of [['mbed', 'bed'], ['mobj', 'object']]) {
    const g = group(kind), off = g.length > 0 && g.every((i) => it.mute?.has(i));
    $(id).disabled = !g.length;
    $(id).setAttribute('aria-pressed', String(off));
  }
  $('mall').disabled = !some;
  const key = `${it.id}/${src.length}`;
  if ($('srcs').dataset.key !== key) {
    $('srcs').dataset.key = key;
    $('srcs').replaceChildren(...src.map((s, i) => el('li', {},
      el('span', { className: `dot ${s.kind}` }), el('span', { className: 'nm' }, s.kind === 'bed' ? `Bed ${s.label}` : s.name), el('small', {}, `${s.track + 1}${s.binaural && !s.lfe ? ` · ${s.binaural}` : ''}`),
      el('button', { type: 'button', className: 'ms', 'aria-label': `Couper ${s.name}`, onclick: () => flip('mute', i) }, 'M'),
      el('button', { type: 'button', className: 'ms', 'aria-label': `Isoler ${s.name}`, onclick: () => flip('solo', i) }, 'S'))));
  }
  [...$('srcs').children].forEach((li, i) => {
    li.classList.toggle('off', !audible(it, i));
    const [m, s] = li.querySelectorAll('button');
    m.setAttribute('aria-pressed', String(!!it.mute?.has(i)));
    s.setAttribute('aria-pressed', String(!!it.solo?.has(i)));
  });
}
function flip(kind, i) {
  const it = player.item, set = (it[kind] ??= new Set());
  if (!set.delete(i)) set.add(i);
  retune();
}
function flipGroup(kind) {
  const it = player.item, g = it.result.sources.map((s, i) => (s.kind === kind ? i : -1)).filter((i) => i >= 0);
  const set = (it.mute ??= new Set()), off = g.every((i) => set.has(i));
  for (const i of g) if (off) set.delete(i); else set.add(i);
  retune();
}

let frame = 0, hits = [];
function tick() {
  cancelAnimationFrame(frame);
  const it = player.item;
  if (!it) return;
  const t = player.position;
  $('ptime').textContent = `${clock(t)} / ${clock(player.duration)}`;
  if (!scrubbing) $('pseek').value = t;
  $('pseek').setAttribute('aria-valuetext', clock(t));
  document.querySelector(`[data-plot="${it.id}"]`)?.playhead?.(t);
  if (settings.monitor && it.result) {
    const view = player.view, f = FORMATS[player.spec.mode];
    drawMeters($('meters'), f, view, player.spec.gain);
    if (!$('rooms').hidden) {
      hits = drawRoom($('top'), 1, it.result.sources, view, (i) => audible(it, i));
      drawRoom($('front'), 2, it.result.sources, view, (i) => audible(it, i));
    }
  }
  if (player.playing) frame = requestAnimationFrame(tick);
}
let scrubbing = false;
$('pp').onclick = () => player.toggle();
$('pclose').append(icon(CROSS));
$('pclose').onclick = () => player.close();
$('pseek').oninput = () => { scrubbing = true; };
$('pseek').onchange = (e) => { scrubbing = false; player.seek(+e.target.value); };
$('pmode').onchange = (e) => { player.item.listen = e.target.value; retune(); };
$('match').onchange = (e) => { settings.match = e.target.checked; save(); };
$('pmon').onclick = () => { settings.monitor = !settings.monitor; save(); };
$('mbed').onclick = () => flipGroup('bed');
$('mobj').onclick = () => flipGroup('object');
$('mall').onclick = () => { player.item.mute = player.item.solo = null; retune(); };
$('top').onclick = (e) => {
  const b = $('top').getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  const h = hits.filter((q) => Math.hypot(q.x - x, q.y - y) < q.r).at(-1);
  if (h) flip('solo', h.i);
};
new ResizeObserver(([e]) => { document.body.style.paddingBottom = e.target.hidden ? '' : `${e.target.offsetHeight + 16}px`; tick(); }).observe($('player'));

// --- Export des rendus -----------------------------------------------------
const hosted = !!window.claude?.use; // la page en ligne ne peut pas enregistrer de WAV
$('render').hidden = hosted; $('norender').hidden = !hosted;
let exporting = null;
function stopExport(message) { exporting?.terminate(); exporting = null; $('rgo').textContent = 'Exporter en WAV'; $('rinfo').textContent = message; }
$('rgo').onclick = () => {
  if (exporting) { stopExport('Export annulé.'); return; }
  const it = player.item, mode = $('rfmt').value, muted = mutedOf(it), partial = muted.some(Boolean);
  if (muted.every(Boolean)) { $('rinfo').textContent = 'Toutes les sources sont coupées.'; return; }
  const name = `${it.name.replace(/\.\w+$/, '')}_${{ bin: 'Binaural-estime', '2.0': 'Stereo-LoRo' }[mode] ?? `${mode}-appli`}${partial ? '_partiel' : ''}.wav`;
  const w = (exporting = new Worker(WORKER_URL));
  $('rgo').textContent = 'Annuler'; $('rinfo').textContent = 'Rendu en cours…';
  w.onerror = (e) => stopExport(`Export impossible : ${e.message || 'mémoire insuffisante ?'}`);
  w.onmessage = ({ data }) => {
    if (data.progress != null) { $('rinfo').textContent = `Rendu en cours, ${Math.round(data.progress * 100)} %`; return; }
    if (data.error) { stopExport(`Export impossible : ${data.error}`); return; }
    const { blob, clipped } = data.done;
    download(blob, name);
    stopExport(`${name} enregistré.${clipped ? ` Attention : ${clipped} échantillons écrêtés à 0 dBFS.` : ''}`);
  };
  w.postMessage({ export: { file: it.file, mode, mode51: settings.mode51, profile: settings.profile, muted, gain: mode === 'bin' ? 10 ** (settings.offset / 20) : 1 } });
};
function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// --- Apprentissage ---------------------------------------------------------
function reanalyse() {
  player.close();
  for (const i of items) if (i.status === 'running' || i.result?.m51) {
    if (i.worker) { i.worker.terminate(); i.worker = null; running--; }
    i.status = 'queued'; i.result = null;
  }
  save(); pump();
}
let learning = null;
const teachers = (list, refs, real51) => list.filter((i) => i.result?.kind === 'adm').map((i) => {
  const b = refs.get(i.id);
  return { item: i, five: real51.get(i.id), bin: b && engineOf(b.name) === 'Dolby' ? b : null };
}).filter((x) => x.five || x.bin);
const keyOf = (t) => t.map((x) => [x.item, x.five, x.bin].map((f) => (f ? `${f.name}:${f.file.size}` : '')).join('|')).join('||');

function showLearning(list, refs, real51) {
  const box = $('learn'), p = settings.profile, t = teachers(list, refs, real51), fresh = t.length && p?.key !== keyOf(t);
  box.hidden = !learning && !p && !fresh;
  if (box.hidden) return;
  if (learning) {
    box.replaceChildren(el('span', { id: 'lstate' }, learning.text), el('button', { id: 'lstop', type: 'button', onclick: () => { learning.stop(); learning = null; render(); } }, 'Annuler'));
    return;
  }
  const kids = [];
  if (p) {
    const part = (n, q) => (q ? `${n} ${fmt(q.blind ?? q.fit)} dB` : null);
    const gaps = [part('5.1', p.five), part('binaural', p.binaural)].filter(Boolean).join(', ');
    const blind = (p.five?.blind ?? p.binaural?.blind) != null;
    kids.push(el('span', {}, `Réglé sur votre Renderer avec ${p.titles} titre${p.titles > 1 ? 's' : ''}. ${blind ? 'Écart maximal sur un titre mis de côté pendant le réglage' : 'Écart restant sur ce titre'} : ${gaps}.${blind ? '' : ' Un second titre permettra de vérifier la précision.'}${p.five?.weak ? ' Ces titres ont trop peu de son sur les côtés et au plafond pour régler les trims 5.1 : ajoutez-en un plus immersif.' : ''}`),
      el('button', { id: 'lforget', type: 'button', onclick: () => { settings.profile = null; reanalyse(); } }, 'Oublier'));
  }
  if (fresh) kids.push(el('span', {}, `${t.length} titre${t.length > 1 ? 's ont' : ' a'} un export du Renderer.`),
    el('button', { id: 'lgo', type: 'button', className: 'main', onclick: () => learn(t) }, p ? 'Régler à nouveau' : 'Régler l’appli sur le Renderer'));
  box.replaceChildren(...kids);
}

async function learn(t) {
  let w = null;
  const job = (learning = { text: 'Réglage en cours…', stop: () => w?.terminate() });
  const show = (text) => { job.text = text; const s = $('lstate'); if (s) s.textContent = text; };
  render();
  const ask = (msg, onP) => new Promise((ok, ko) => {
    w = new Worker(WORKER_URL);
    w.onmessage = ({ data }) => { if (data.progress != null) { onP?.(data.progress); return; } w.terminate(); if (data.error) ko(new Error(data.error)); else ok(data); };
    w.onerror = (e) => { w.terminate(); ko(new Error(e.message || 'mémoire insuffisante ?')); };
    w.postMessage(msg);
  });
  try {
    const seen = [];
    for (const [k, x] of t.entries()) {
      const { seen: o } = await ask({ learn: { file: x.item.file, five: x.five?.file, bin: x.bin?.file, mode51: settings.mode51 } },
        (v) => show(`Comparaison avec le Renderer, titre ${k + 1} sur ${t.length}, ${Math.round(v * 100)} %`));
      if (learning !== job) return;
      seen.push(o);
    }
    const { profile } = await ask({ conclude: seen });
    if (learning !== job) return;
    settings.profile = { ...profile, key: keyOf(t) };
    settings.offset = 0;
    learning = null;
    reanalyse();
  } catch (e) { if (learning === job) { learning = null; say(`Réglage impossible : ${e.message}`); render(); } }
}

// --- Commandes ------------------------------------------------------------
function save() {
  try { localStorage.setItem('atmos-loudness', JSON.stringify(settings)); } catch { /* stockage indisponible */ }
  showSettings(); render();
}
function showSettings() { for (const k of Object.keys(DEFAULTS)) if (document.activeElement !== $(k)) $(k).value = settings[k]; }
for (const k of ['target', 'tpMax', 'offset']) {
  $(k).oninput = (e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v) && e.target.validity.valid) { settings[k] = v; save(); } };
  $(k).onblur = showSettings;
}
$('mode51').onchange = (e) => {
  settings.mode51 = e.target.value;
  settings.profile = null; // appris avec un autre downmix
  reanalyse();
};
$('settings').onsubmit = (e) => e.preventDefault();
$('pick').onclick = () => $('files').click();
$('files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
$('clear').onclick = () => { learning?.stop(); learning = null; player.close(); for (const i of items) if (i.worker) { i.worker.terminate(); running--; } items.length = 0; notice = ''; say(''); render(); };
const rows = () => table(items, pair(items).refs, settings);
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(toTsv(rows())); say('Tableau copié : collez-le dans Excel, Numbers ou un mail.'); } catch { say('Copie refusée par le navigateur.'); }
};
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
let downloads = null;
if (window.claude?.use) {
  $('csv').hidden = true;
  window.claude.use('downloads').then((d) => { downloads = d; $('csv').hidden = !d; }, () => {});
}
$('csv').onclick = async () => {
  const filename = `loudness-atmos-${stamp()}.csv`, data = toCsv(rows());
  if (downloads) { try { await downloads.save({ filename, data }); } catch { say('Export annulé.'); } return; }
  download(new Blob([data], { type: 'text/csv' }), filename);
};

async function walk(entry, out) {
  if (entry.isFile) { await new Promise((ok) => entry.file((f) => { out.push(f); ok(); }, ok)); return; }
  const rd = entry.createReader();
  for (;;) {
    const batch = await new Promise((ok) => rd.readEntries(ok, () => ok([])));
    if (!batch.length) return;
    for (const e of batch) await walk(e, out);
  }
}
let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); depth++; $('drop').classList.add('over'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').classList.remove('over'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault(); depth = 0; $('drop').classList.remove('over');
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const plain = [...e.dataTransfer.files];
  if (!entries.length) { addFiles(plain); return; }
  const out = [];
  for (const x of entries) await walk(x, out);
  addFiles(out);
});
const resize = new ResizeObserver(() => document.querySelectorAll('.scale,.plot').forEach((s) => s.draw()));
resize.observe($('list'));

showSettings();
render();
