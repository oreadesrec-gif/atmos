import { sliding, toLufs } from './loudness.js';
import { Player } from './player.js';
import { fmt, clock, verdict, pair, binauralOf, calibration, album, table, toCsv, toTsv, MODES } from './report.js';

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
const settings = { ...DEFAULTS };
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
    w.postMessage({ file: it.file, mode51: settings.mode51 });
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
  const { refs, taken } = pair(items);
  const { target, tpMax, offset } = settings;
  $('drop').classList.toggle('empty', !items.length);
  $('results').hidden = !items.length;
  const shown = items.filter((i) => !taken.has(i.id));

  const cal = calibration(items.filter((i) => i.result), refs);
  const c = $('calib');
  c.hidden = !cal || Math.abs(cal.offset - offset) < 0.05 || !items.some((i) => i.result?.m51 && !refs.has(i.id));
  if (!c.hidden) c.replaceChildren(
    el('span', {}, `Vos exports binauraux réels se situent à ${fmt(cal.offset, true)} dB de l’estimation (${cal.count} titre${cal.count > 1 ? 's' : ''}${cal.count > 1 ? `, dispersion ${fmt(cal.spread)} dB` : ''}).`),
    el('button', { id: 'apply', type: 'button', onclick: () => { settings.offset = cal.offset; save(); } }, `Calibrer à ${fmt(cal.offset, true)} dB`));

  const al = album(items, refs, offset), box = $('album');
  box.hidden = !al || al.count < 2;
  if (!box.hidden) {
    const passing = items.filter((i) => i.result?.m51 && verdict(i.result.m51, target, tpMax).ok).length;
    const cell = (label, value, unit) => el('div', {}, el('small', {}, label), el('b', {}, value, unit ? el('i', {}, unit) : null));
    box.replaceChildren(
      cell(`Titres conformes à ${fmt(target)} LKFS`, `${passing} / ${al.count}`),
      cell('Album en 5.1', fmt(al.m51), 'LKFS'),
      cell(al.estimated ? 'Album en binaural, estimé' : 'Album en binaural', fmt(al.binaural), 'LKFS'),
      cell(`Titre le plus fort : ${fmt(al.loudest.result.m51.integrated)} LKFS en 5.1`, al.loudest.name));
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
  return { b, list: [{ k: 'm51', n: '5.1', m: r.m51 }, { k: 'm714', n: '7.1.4', m: r.m714 }, { k: 'bin', n: 'Binaural', m: b, est: b.source === 'estimated' }].filter((x) => x.m) };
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
  const v = verdict(it.result.m51, target, tpMax);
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

  const measure = el('table', {}, el('thead', {}, el('tr', {}, ...['Mesure', 'Intégrée', 'LRA', 'Court terme max', 'Momentanée max', 'True peak', 'Canal et instant'].map((t) => el('th', { scope: 'col' }, t)))),
    el('tbody', {}, ...list.map((x) => el('tr', {}, el('th', { scope: 'row' }, x.est ? 'Binaural estimé' : x.n), ...[fmt(x.m.integrated), fmt(x.m.lra), fmt(x.m.maxS), fmt(x.m.maxM), fmt(x.m.truePeak),
      Number.isFinite(x.m.truePeak) ? `${x.m.truePeakChannel} à ${clock(x.m.truePeakAt)}` : '–'].map((t) => el('td', {}, t))))));
  const tpSrc = list[0], peaks = el('table', {}, el('thead', {}, el('tr', {}, ...tpSrc.m.peaks.map((p) => el('th', { scope: 'col' }, p.name)))), el('tbody', {}, el('tr', {}, ...tpSrc.m.peaks.map((p) => el('td', {}, fmt(p.db))))));

  const info = [['Format', `${r.layout === 'Atmos' ? 'ADM BWF Dolby Atmos' : `WAV ${r.layout}`}, ${r.channels} canaux, ${r.sampleRate / 1000} kHz, ${r.bits} bits`.replace('.', r.layout.includes('.') ? '.' : ',')], ['Durée', clock(r.duration)]];
  const v = verdict(r.m51, settings.target, settings.tpMax);
  if (v?.gain) info.push(['Correction', `Baisser le mix de ${fmt(-v.gain)} dB pour respecter la cible et le true peak`]);
  if (m?.programme) info.push(['Programme', m.programme]);
  if (r.kind === 'adm') info.push(['Contenu', `${m.bedChannels} canaux de bed, ${m.objects} objet${m.objects > 1 ? 's' : ''}`]);
  if (m?.tool) info.push(['Créé avec', m.tool]);
  if (r.mode51) info.push(['Downmix 5.1', `${MODES[r.mode51]}${settings.mode51 !== 'auto' ? ' (imposé)' : m?.downmix51 ? ' (lu dans le fichier)' : ' (par défaut)'}`]);
  const t = m?.trim51;
  if (t && !t.auto) info.push(['Trims 5.1', `centre ${fmt(t.center, true)}, surround ${fmt(t.surround, true)}, plafond ${fmt(t.height, true)} dB`]);
  const modes = Object.entries(m?.binaural ?? {});
  if (modes.length) info.push(['Modes binauraux', modes.map(([k, n]) => `${n} ${k[0].toUpperCase() + k.slice(1)}`).join(', ')]);
  const dl = el('dl', {}, ...info.flatMap(([k, x]) => [el('dt', {}, k), el('dd', {}, x)]));
  if (r.m51) {
    const mine = refs.get(it.id);
    const free = items.filter((i) => i.result && !i.result.m51 && (i === mine || !taken.has(i.id)));
    const sel = el('select', { id: `r${it.id}`, onchange: (e) => { it.ref = e.target.value === 'none' ? 'none' : +e.target.value; render(); if (player.item === it) start(it, player.position, player.playing); } },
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

// --- Écoute ----------------------------------------------------------------
const player = new Player(WORKER_URL, () => syncPlayer(), (m) => say(`Écoute impossible : ${m}`));
const level = (it) => 10 ** (binauralOf(it, pair(items).refs, settings.offset).shift / 20);

function start(it, at = 0, play = true) {
  const src = pair(items).refs.get(it.id) ?? it, r = src.result;
  try {
    player.load(it, src.file, { sampleRate: r.sampleRate, duration: r.duration, at: Math.min(at, r.duration), gain: level(it), play });
    player.source = src !== it ? `Export binaural : ${src.name}` : r.binaural.simulated ? 'Binaural estimé, au casque' : 'Fichier stéréo ou binaural';
  } catch (e) { player.close(); say(`Écoute impossible : ${e.message}`); }
  syncPlayer();
}
function listen(it) { if (player.item === it) player.toggle(); else start(it); }

function syncPlayer() {
  const { item, playing } = player;
  $('player').hidden = !item;
  document.body.classList.toggle('listening', !!item);
  for (const b of document.querySelectorAll('[data-play]')) {
    const on = playing && +b.dataset.play === item?.id;
    b.replaceChildren(icon(on ? PAUSE : PLAY));
    b.setAttribute('aria-label', `${on ? 'Mettre en pause' : 'Écouter le binaural de'} ${items.find((i) => i.id === +b.dataset.play)?.name ?? ''}`);
  }
  if (!item) { document.querySelectorAll('.plot').forEach((s) => s.draw()); return; }
  if (item.result) player.setGain(level(item));
  $('pp').replaceChildren(icon(playing ? PAUSE : PLAY));
  $('pp').setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  $('ptitle').textContent = item.name;
  $('psource').textContent = player.source ?? '';
  $('pseek').max = player.duration;
  tick();
}
let frame = 0;
function tick() {
  cancelAnimationFrame(frame);
  if (!player.item) return;
  const t = player.position;
  $('ptime').textContent = `${clock(t)} / ${clock(player.duration)}`;
  if (!scrubbing) $('pseek').value = t;
  $('pseek').setAttribute('aria-valuetext', clock(t));
  document.querySelector(`[data-plot="${player.item.id}"]`)?.playhead?.(t);
  if (player.playing) frame = requestAnimationFrame(tick);
}
let scrubbing = false;
$('pp').onclick = () => player.toggle();
$('pclose').append(icon(CROSS));
$('pclose').onclick = () => player.close();
$('pseek').oninput = () => { scrubbing = true; };
$('pseek').onchange = (e) => { scrubbing = false; player.seek(+e.target.value); };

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
  for (const i of items) if (i.status === 'running' || i.result?.m51) {
    if (i.worker) { i.worker.terminate(); i.worker = null; running--; }
    i.status = 'queued'; i.result = null;
  }
  save(); pump();
};
$('settings').onsubmit = (e) => e.preventDefault();
$('pick').onclick = () => $('files').click();
$('files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
$('clear').onclick = () => { player.close(); for (const i of items) if (i.worker) { i.worker.terminate(); running--; } items.length = 0; notice = ''; say(''); render(); };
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
  const a = el('a', { href: URL.createObjectURL(new Blob([data], { type: 'text/csv' })), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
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
