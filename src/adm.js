// Construit une « scène » (sources + trajectoires) à partir de l'ADM d'un BW64,
// ou d'un simple WAV multicanal.
import { parseChna } from './wav.js';
import { parseDbmd } from './dbmd.js';

// Positions dans le cube de salle Dolby : x gauche→droite, y arrière→avant, z sol→plafond.
const POS = {
  L: [-1, 1, 0], R: [1, 1, 0], C: [0, 1, 0], LFE: [-1, 1, 0],
  Lss: [-1, 0, 0], Rss: [1, 0, 0], Lrs: [-1, -1, 0], Rrs: [1, -1, 0],
  Ls: [-1, -1, 0], Rs: [1, -1, 0], Cs: [0, -1, 0],
  Lw: [-1, 0.5, 0], Rw: [1, 0.5, 0],
  Ltf: [-1, 1, 1], Rtf: [1, 1, 1], Ltm: [-1, 0, 1], Rtm: [1, 0, 1], Ltr: [-1, -1, 1], Rtr: [1, -1, 1],
};
const LABEL = {
  LTS: 'Ltm', RTS: 'Rtm', LSS: 'Lss', RSS: 'Rss', LRS: 'Lrs', RRS: 'Rrs', L: 'L', R: 'R', C: 'C', LFE: 'LFE',
  LS: 'Ls', RS: 'Rs', LW: 'Lw', RW: 'Rw', LTF: 'Ltf', RTF: 'Rtf', LTM: 'Ltm', RTM: 'Rtm', LTR: 'Ltr', RTR: 'Rtr',
  'M+030': 'L', 'M-030': 'R', 'M+000': 'C', LFE1: 'LFE', LFE2: 'LFE', 'M+110': 'Ls', 'M-110': 'Rs',
  'M+090': 'Lss', 'M-090': 'Rss', 'M+135': 'Lrs', 'M-135': 'Rrs', 'M+180': 'Cs', 'M+060': 'Lw', 'M-060': 'Rw',
  'U+030': 'Ltf', 'U-030': 'Rtf', 'U+045': 'Ltf', 'U-045': 'Rtf', 'U+090': 'Ltm', 'U-090': 'Rtm',
  'U+110': 'Ltr', 'U-110': 'Rtr', 'U+135': 'Ltr', 'U-135': 'Rtr',
};
// Définitions communes BS.2094 (absentes de l'axml quand un bed y fait référence).
const COMMON = {
  '0001': 'L', '0002': 'R', '0003': 'C', '0004': 'LFE', '0005': 'Ls', '0006': 'Rs', '0009': 'Cs',
  '000a': 'Lss', '000b': 'Rss', '000d': 'Ltf', '000f': 'Rtf', '0010': 'Ltr', '0012': 'Rtr', '0013': 'Ltm', '0014': 'Rtm',
  '0018': 'Lw', '0019': 'Rw', '001c': 'Lrs', '001d': 'Rrs', '001e': 'Ltr', '001f': 'Rtr', '0020': 'LFE', '0021': 'LFE',
  '0022': 'Ltf', '0023': 'Rtf',
};
const SIDE = { Ls: 110, Rs: -110 }; // 5.1 : azimut réel, pour le binaural

const WAV_LAYOUTS = {
  6: ['5.1', 'L R C LFE Ls Rs'],
  8: ['7.1', 'L R C LFE Lss Rss Lrs Rrs'],
  10: ['7.1.2', 'L R C LFE Lss Rss Lrs Rrs Ltm Rtm'],
  12: ['7.1.4', 'L R C LFE Lss Rss Lrs Rrs Ltf Rtf Ltr Rtr'],
  14: ['7.1.6', 'L R C LFE Lss Rss Lrs Rrs Ltf Rtf Ltm Rtm Ltr Rtr'],
  16: ['9.1.6', 'L R C LFE Lss Rss Lrs Rrs Lw Rw Ltf Rtf Ltm Rtm Ltr Rtr'],
};

// Ordre WAVE-EX : celui des bits du masque de canaux, écrit notamment par le Dolby Atmos Renderer.
const MASK = ['L', 'R', 'C', 'LFE', 'Lrs', 'Rrs', null, null, null, 'Lss', 'Rss', null, 'Ltf', null, 'Rtf', 'Ltr', null, 'Rtr'];
function maskLabels(mask, channels) {
  const out = [];
  for (let b = 0; b < 32; b++) if ((mask >>> b) & 1) { if (!MASK[b]) return null; out.push(MASK[b]); }
  return out.length === channels ? out : null;
}

export function buildScene(wav) {
  const { fmt, frames, chunks } = wav;
  const base = { sampleRate: fmt.sampleRate, frames, warnings: [] };
  if (wav.data.truncated) base.warnings.push('Fichier tronqué : seule la partie présente est analysée.');
  if (chunks.axml && chunks.chna) return admScene(wav, base);
  if (chunks.axml || chunks.dbmd) base.warnings.push('Métadonnées ADM incomplètes : fichier traité comme un WAV multicanal.');
  if (fmt.channels === 2) return { ...base, kind: 'stereo', layout: '2.0', sources: [] };

  const def = WAV_LAYOUTS[fmt.channels];
  if (!def) throw new Error(`WAV de ${fmt.channels} canaux sans métadonnées ADM : disposition inconnue (attendu : ADM BWF, 2.0, 5.1, 7.1, 7.1.2, 7.1.4, 7.1.6 ou 9.1.6).`);
  // En 5.1, les arrières (0x3F) et les côtés (0x60F) désignent les mêmes surrounds.
  const marked = fmt.channels > 6 ? maskLabels(fmt.mask, fmt.channels) : null;
  const labels = marked ?? def[1].split(' ');
  if ([8, 12].includes(fmt.channels) && !marked)
    base.warnings.push(`${def[0]} sans ordre de canaux déclaré : côtés supposés avant arrières (${def[1]}).`);
  const sources = labels.map((label, i) => bed(i, label));
  return { ...base, kind: 'channels', layout: def[0], sources, meta: null };
}

function bed(track, label, extra = {}) {
  const [x, y, z] = POS[label];
  return {
    track, kind: 'bed', label, name: label, lfe: label === 'LFE', azimuth: SIDE[label] ?? null,
    start: 0, end: Infinity, binaural: null, trimBypass: false,
    blocks: [block({ x, y, z })], ...extra,
  };
}

const block = (o) => ({
  start: 0, ramp: 0, gain: 1, x: 0, y: 1, z: 0, w: 0, d: 0, h: 0, lock: false, lockDist: null, zones: null, ...o,
});

// --- ADM ------------------------------------------------------------------

function admScene(wav, base) {
  const fs = wav.fmt.sampleRate;
  const chna = parseChna(wav.chunks.chna);
  const db = wav.chunks.dbmd ? parseDbmd(wav.chunks.dbmd) : null;
  const xml = new TextDecoder().decode(wav.chunks.axml);
  const adm = parseAdm(xml, fs);
  if (!wav.chunks.dbmd) base.warnings.push('Pas de bloc Dolby « dbmd » : downmix 5.1 et modes binauraux par défaut.');

  const byUid = new Map(chna.map((c) => [c.uid, c]));
  const sources = [];
  const unsupported = new Set();

  const add = (c, obj) => {
    if (c.track > wav.fmt.channels) { base.warnings.push(`Piste ${c.track} référencée mais absente de l'audio.`); return; }
    const cfId = channelFormatId(c, adm);
    const cf = adm.channels.get(cfId);
    const type = cfId ? cfId.slice(3, 7) : '';
    const i = c.track - 1;
    const common = {
      track: i,
      name: (type === '0003' && obj?.name) || cf?.name || obj?.name || `Piste ${c.track}`,
      start: obj?.start ?? 0,
      end: obj?.duration != null ? obj.start + obj.duration : Infinity,
      binaural: db?.binaural[i] ?? null,
      trimBypass: db?.trimBypass[i] ?? false,
    };
    const objGain = obj ? (obj.mute ? 0 : obj.gain) : 1;
    let src;
    if (type === '0001') {
      const label = bedLabel(cf, cfId);
      const b0 = cf?.blocks[0];
      if (label) src = bed(i, label, common);
      else if (b0) src = { ...common, kind: 'bed', label: cf.name, lfe: false, azimuth: null, blocks: [block({ x: b0.x, y: b0.y, z: b0.z })] };
      else { unsupported.add(`canal ${cfId}`); return; }
      if (cf?.lfe) src.lfe = true;
      src.blocks[0].gain = b0?.gain ?? 1;
    } else if (type === '0003') {
      if (!cf?.blocks.length) { unsupported.add(`objet ${cfId} sans position`); return; }
      if (cf.diverge) unsupported.add('divergence');
      src = { ...common, kind: 'object', label: common.name, lfe: false, azimuth: null, blocks: cf.blocks };
    } else {
      unsupported.add({ '0002': 'Matrix', '0004': 'HOA', '0005': 'Binaural' }[type] ?? `type ${type || '?'}`);
      return;
    }
    if (objGain !== 1) src.blocks = src.blocks.map((b) => ({ ...b, gain: b.gain * objGain }));
    if (obj?.start || src.blocks[0].start) {
      const o = obj?.start ?? 0;
      src.blocks = src.blocks.map((b) => ({ ...b, start: b.start + o }));
    }
    sources.push(src);
  };

  // Décalage non conforme : certains outils écrivent le timecode de début dans l'objet.
  const shift = adm.programmeStart > 0 && [...adm.objects].every((o) => o.start >= Math.max(1, adm.programmeStart)) && adm.programmeStart >= base.frames
    ? adm.programmeStart : 0;
  for (const o of adm.objects) {
    o.start -= shift;
    for (const uid of o.uids) if (byUid.has(uid)) add(byUid.get(uid), o);
  }
  if (!sources.length) for (const c of chna) add(c, null);
  if (!sources.length) throw new Error("ADM lu, mais aucune piste n'a pu être associée à un bed ou un objet.");
  if (unsupported.size) base.warnings.push(`Éléments ADM ignorés : ${[...unsupported].join(', ')}.`);
  if (db?.trim51?.auto) base.warnings.push('Trims 5.1 « automatiques » : valeurs non publiées par Dolby, comptées à 0 dB.');
  if (db?.trim51?.balance) base.warnings.push('Balance avant/arrière 5.1 manuelle non simulée.');
  return {
    ...base, kind: 'adm', layout: 'Atmos', sources,
    meta: {
      programme: adm.programmeName,
      bedChannels: sources.filter((s) => s.kind === 'bed').length,
      objects: sources.filter((s) => s.kind === 'object').length,
      tool: db?.tool ?? null,
      downmix51: db?.downmix51 ?? null,
      trim51: db?.trim51 ?? null,
      binaural: countModes(sources),
    },
  };
}

function countModes(sources) {
  const r = {};
  for (const s of sources) if (s.binaural && !s.lfe) r[s.binaural] = (r[s.binaural] ?? 0) + 1;
  return r;
}

function channelFormatId(c, adm) {
  const ref = c.trackRef;
  if (ref.startsWith('AC_')) return ref.slice(0, 11);
  const stream = adm.tracks.get(ref);
  const viaStream = stream && adm.streams.get(stream);
  if (viaStream) return viaStream;
  return ref.startsWith('AT_') ? `AC_${ref.slice(3, 11)}` : null;
}

function bedLabel(cf, id) {
  if (cf) {
    for (const l of cf.labels) {
      const k = l.trim().toUpperCase().replace(/^URN:.*:/, '').replace(/^R[CS]_/, '');
      if (LABEL[k]) return LABEL[k];
    }
    if (cf.lfe) return 'LFE';
    if (cf.blocks.length) return null;
  }
  return COMMON[id.slice(7).toLowerCase()] ?? null;
}

const local = (n) => n.slice(n.indexOf(':') + 1);
const unescapeXml = (s) => s.includes('&')
  ? s.replace(/&(#x?[0-9a-f]+|lt|gt|amp|quot|apos);/gi, (m, e) => e[0] === '#'
    ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]) : s;

function attrs(s) {
  const o = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[local(m[1])] = unescapeXml(m[2] ?? m[3]);
  return o;
}

export function parseTime(s, fs) {
  if (s == null) return null;
  const m = /^(\d+):(\d+):(\d+)(?:\.(\d+))?(?:S(\d+))?$/.exec(s.trim());
  if (!m) return null;
  const whole = +m[1] * 3600 + +m[2] * 60 + +m[3];
  const frac = !m[4] ? 0 : m[5] ? +m[4] / +m[5] : +`0.${m[4]}`;
  return Math.round((whole + frac) * fs);
}

const gainOf = (n) => {
  const v = parseFloat(n.t);
  if (!Number.isFinite(v)) return 1;
  return n.a.gainUnit === 'dB' ? 10 ** (v / 20) : v;
};

// Analyse XML en flux : les nœuds <audioBlockFormat> (jusqu'à plusieurs
// centaines de milliers) sont convertis puis oubliés au fil de la lecture.
export function parseAdm(xml, fs) {
  const adm = { channels: new Map(), streams: new Map(), tracks: new Map(), objects: [], programmeName: null, programmeStart: 0 };
  const re = /<(?:!--[\s\S]*?-->|\?[\s\S]*?\?>|!\[CDATA\[[\s\S]*?\]\]>|![^>]*>|(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>)/g;
  const stack = [{ n: '#', a: {}, k: [], t: '' }];
  let textFrom = 0;
  let programmes = 0;

  const close = (node) => {
    const parent = stack[stack.length - 1];
    switch (node.n) {
      case 'audioBlockFormat':
        (parent.blocks ??= []).push(node);
        if (parent.n === 'audioChannelFormat') { (parent.out ??= []).push(convertBlock(node, fs, parent)); parent.blocks = null; }
        return;
      case 'audioChannelFormat': {
        const low = node.k.find((x) => x.n === 'frequency' && x.a.typeDefinition === 'lowPass');
        const high = node.k.some((x) => x.n === 'frequency' && x.a.typeDefinition === 'highPass');
        adm.channels.set(node.a.audioChannelFormatID, {
          name: node.a.audioChannelFormatName, labels: node.labels ?? [], diverge: !!node.diverge,
          lfe: !!low && !high && parseFloat(low.t) <= 200, blocks: finishBlocks(node.out ?? []),
        });
        return;
      }
      case 'audioStreamFormat': {
        const ref = node.k.find((x) => x.n === 'audioChannelFormatIDRef');
        if (ref) adm.streams.set(node.a.audioStreamFormatID, ref.t.trim());
        return;
      }
      case 'audioTrackFormat': {
        const ref = node.k.find((x) => x.n === 'audioStreamFormatIDRef');
        if (ref) adm.tracks.set(node.a.audioTrackFormatID, ref.t.trim());
        return;
      }
      case 'audioProgramme':
        if (!programmes++) {
          adm.programmeName = node.a.audioProgrammeName ?? null;
          adm.programmeStart = parseTime(node.a.start, fs) ?? 0;
        }
        return;
      case 'audioObject': {
        const g = node.k.find((x) => x.n === 'gain');
        const mute = node.k.find((x) => x.n === 'mute');
        adm.objects.push({
          name: node.a.audioObjectName, start: parseTime(node.a.start ?? node.a.startTime, fs) ?? 0, duration: parseTime(node.a.duration, fs),
          gain: g ? gainOf(g) : 1, mute: mute?.t.trim() === '1',
          uids: node.k.filter((x) => x.n === 'audioTrackUIDRef').map((x) => x.t.trim()),
        });
        return;
      }
      default:
        parent.k.push(node);
    }
  };

  for (let m; (m = re.exec(xml)); ) {
    if (!m[2]) continue;
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length < 2) break;
      if (!top.k.length) top.t = unescapeXml(xml.slice(textFrom, m.index));
      stack.pop();
      close(top);
    } else {
      const node = { n: local(m[2]), a: m[3].includes('=') ? attrs(m[3]) : {}, k: [], t: '' };
      if (m[4]) close(node);
      else { stack.push(node); textFrom = re.lastIndex; }
    }
  }
  return adm;
}

function convertBlock(n, fs, channel) {
  const b = block({ start: parseTime(n.a.rtime, fs) ?? 0 });
  const dur = parseTime(n.a.duration, fs);
  let jump = false, interp = null, cart = false, az = null, el = 0, dist = 1;
  const p = {};
  for (const c of n.k) {
    switch (c.n) {
      case 'cartesian': cart = c.t.trim() === '1'; break;
      case 'position': {
        const v = parseFloat(c.t);
        const k = c.a.coordinate;
        if (!c.a.bound && Number.isFinite(v)) {
          if (k === 'azimuth') az = v; else if (k === 'elevation') el = v; else if (k === 'distance') dist = v; else p[k] = v;
        }
        break;
      }
      case 'gain': b.gain = gainOf(c); break;
      case 'width': b.w = parseFloat(c.t) || 0; break;
      case 'depth': b.d = parseFloat(c.t) || 0; break;
      case 'height': b.h = parseFloat(c.t) || 0; break;
      case 'jumpPosition':
        jump = c.t.trim() === '1';
        if (c.a.interpolationLength != null) interp = Math.round(parseFloat(c.a.interpolationLength) * fs);
        break;
      case 'channelLock':
        b.lock = c.t.trim() === '1';
        b.lockDist = c.a.maxDistance != null ? parseFloat(c.a.maxDistance) : null;
        break;
      case 'zoneExclusion':
        b.zones = c.k.filter((z) => z.a.minX != null)
          .map((z) => ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ'].map((k) => parseFloat(z.a[k])));
        if (!b.zones.length) b.zones = null;
        break;
      case 'objectDivergence': if (parseFloat(c.t) > 0) channel.diverge = true; break;
      case 'speakerLabel': (channel.labels ??= []).push(c.t); break;
    }
  }
  if (az !== null && !cart) {
    [b.x, b.y, b.z] = polarToRoom(az, el, dist);
    // Étendue exprimée en degrés : approximation dans l'échelle 0–1 du cube.
    b.w = Math.min(1, b.w / 360); b.h = Math.min(1, b.h / 180); b.d = Math.min(1, b.d);
  } else {
    const clip = (v, d) => Math.max(-1, Math.min(1, v ?? d));
    b.x = clip(p.X, 0); b.y = clip(p.Y, 0); b.z = clip(p.Z, 0);
  }
  b.ramp = jump ? (interp ?? 0) : (dur ?? 0);
  return b;
}

// Retire les blocs redondants : beaucoup d'exports répètent la même position.
function finishBlocks(list) {
  if (list.length < 2) { if (list[0]) list[0].ramp = 0; return list; }
  list.sort((a, b) => a.start - b.start);
  const keys = ['gain', 'x', 'y', 'z', 'w', 'd', 'h', 'lock', 'lockDist'];
  const out = [list[0]];
  list[0].ramp = 0;
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    const last = out[out.length - 1];
    // Un bloc identique n'est supprimable que si la rampe précédente est achevée.
    if (keys.every((k) => a[k] === b[k]) && !a.zones && !b.zones && last.start + last.ramp <= b.start) continue;
    out.push(b);
  }
  return out;
}

// --- Géométrie ------------------------------------------------------------
// Salle Dolby : enceintes à ±30° (coins avant), ±90° (côtés), ±135° (coins arrière).

const warp = (a, from, to) => {
  const s = Math.sign(a), v = Math.abs(a);
  for (let i = 1; i < from.length; i++)
    if (v <= from[i]) return s * (to[i - 1] + ((v - from[i - 1]) * (to[i] - to[i - 1])) / (from[i] - from[i - 1]));
  return s * to[to.length - 1];
};
const CUBE = [0, 45, 90, 135, 180], REAL = [0, 30, 90, 135, 180];

export function roomToPolar(x, y, z) {
  const r = Math.max(Math.abs(x), Math.abs(y));
  const az = r < 1e-9 ? 0 : warp((Math.atan2(-x, y) * 180) / Math.PI, CUBE, REAL);
  const el = r < 1e-9 && Math.abs(z) < 1e-9 ? 0 : (Math.atan2(z, r) * 180) / Math.PI;
  return [az, el];
}

export function polarToRoom(az, el, dist = 1) {
  let a = ((((az + 180) % 360) + 360) % 360) - 180;
  a = (warp(a, REAL, CUBE) * Math.PI) / 180;
  const e = (Math.max(-90, Math.min(90, el)) * Math.PI) / 180;
  const k = 1 / Math.max(Math.abs(Math.sin(a)), Math.abs(Math.cos(a)));
  const [r, z] = Math.abs(Math.tan(e)) <= 1 ? [1, Math.tan(e)] : [Math.abs(1 / Math.tan(e)), Math.sign(e)];
  return [-Math.sin(a) * k * r * dist, Math.cos(a) * k * r * dist, z * dist];
}
