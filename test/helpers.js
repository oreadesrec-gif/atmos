// Fabrique de fichiers de test : WAV 24 bits et ADM BWF au profil Dolby.
import { open } from 'node:fs/promises';

export const memReader = (u8) => ({ size: u8.length, read: async (o, n) => u8.slice(o, o + n) });
export async function fileReader(path) {
  const h = await open(path);
  return { size: (await h.stat()).size, read: async (o, n) => { const b = new Uint8Array(n); const r = await h.read(b, 0, n, o); return b.subarray(0, r.bytesRead); }, close: () => h.close() };
}

export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function noise(n, amp, seed) { // bruit rosé
  const r = rng(seed), o = new Float32Array(n);
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < n; i++) { const w = r() * 2 - 1; a = 0.997 * a + 0.03 * w; b = 0.96 * b + 0.08 * w; c = 0.6 * c + 0.3 * w; o[i] = amp * (a + b + c + w * 0.1); }
  return o;
}
export function sine(n, f, amp, fs = 48000, phase = 0) {
  const o = new Float64Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * Math.sin((2 * Math.PI * f * i) / fs + phase);
  return o;
}

export function wavBytes(chans, { fs = 48000, chunks = {}, riff = 'RIFF', float = false } = {}) {
  const n = chans[0].length, C = chans.length, bps = float ? 4 : 3;
  const enc = new TextEncoder();
  const extra = Object.entries(chunks).map(([id, d]) => [id, typeof d === 'string' ? enc.encode(d) : d]);
  const big = riff !== 'RIFF';
  const dataLen = n * C * bps;
  const total = 12 + (big ? 36 : 0) + 24 + 8 + dataLen + (dataLen & 1) + extra.reduce((s, [, d]) => s + 8 + d.length + (d.length & 1), 0);
  const u = new Uint8Array(total), v = new DataView(u.buffer);
  let p = 0;
  const id = (s) => { for (const c of s) u[p++] = c.charCodeAt(0); };
  const u32 = (x) => { v.setUint32(p, x, true); p += 4; };
  const u16 = (x) => { v.setUint16(p, x, true); p += 2; };
  id(riff); u32(big ? 0xffffffff : total - 8); id('WAVE');
  if (big) { id('ds64'); u32(28); v.setBigUint64(p, BigInt(total - 8), true); v.setBigUint64(p + 8, BigInt(dataLen), true); v.setBigUint64(p + 16, BigInt(n), true); p += 24; u32(0); }
  id('fmt '); u32(16); u16(float ? 3 : 1); u16(C); u32(fs); u32(fs * C * bps); u16(C * bps); u16(bps * 8);
  id('data'); u32(big ? 0xffffffff : dataLen);
  for (let i = 0; i < n; i++) for (let c = 0; c < C; c++) {
    if (float) { v.setFloat32(p, chans[c][i], true); p += 4; continue; }
    const s = Math.max(-8388608, Math.min(8388607, Math.round(chans[c][i] * 8388608)));
    u[p++] = s & 255; u[p++] = (s >> 8) & 255; u[p++] = (s >> 16) & 255;
  }
  if (dataLen & 1) p++;
  for (const [k, d] of extra) { id(k); u32(d.length); u.set(d, p); p += d.length + (d.length & 1); }
  return u;
}

const time = (s) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${(s % 60).toFixed(5).padStart(8, '0')}`;
const hex = (n, w) => n.toString(16).padStart(w, '0');
const BED = [['L', -1, 1, 0], ['R', 1, 1, 0], ['C', 0, 1, 0], ['LFE', -1, 1, -1], ['Lss', -1, 0, 0], ['Rss', 1, 0, 0], ['Lrs', -1, -1, 0], ['Rrs', 1, -1, 0], ['Lts', -1, 0, 1], ['Rts', 1, 0, 1]];

// tracks : { bed: 'Lss', audio } ou { audio, blocks: [{ t, x, y, z, w, d, h, gain }] }
export function admBwf(tracks, { fs = 48000, dbmd = null, riff = 'BW64', interp = 0.005208 } = {}) {
  const dur = tracks[0].audio.length / fs;
  const ob = [], pk = [], ch = [], st = [], tr = [], uid = [], rows = [];
  const bed = tracks.map((t, i) => [t, i]).filter(([t]) => t.bed);
  const push = (type, idx, i, chXml, pack) => {
    const c = `${type}${hex(0x1000 + idx, 4)}`;
    ch.push(chXml(`AC_${c}`));
    st.push(`<audioStreamFormat audioStreamFormatID="AS_${c}" audioStreamFormatName="s${i}" formatLabel="0001" formatDefinition="PCM"><audioChannelFormatIDRef>AC_${c}</audioChannelFormatIDRef><audioTrackFormatIDRef>AT_${c}_01</audioTrackFormatIDRef></audioStreamFormat>`);
    tr.push(`<audioTrackFormat audioTrackFormatID="AT_${c}_01" audioTrackFormatName="t${i}" formatLabel="0001" formatDefinition="PCM"><audioStreamFormatIDRef>AS_${c}</audioStreamFormatIDRef></audioTrackFormat>`);
    uid.push(`<audioTrackUID UID="ATU_${hex(i + 1, 8)}" sampleRate="${fs}" bitDepth="24"><audioTrackFormatIDRef>AT_${c}_01</audioTrackFormatIDRef><audioPackFormatIDRef>${pack}</audioPackFormatIDRef></audioTrackUID>`);
    rows.push([i + 1, `ATU_${hex(i + 1, 8)}`, `AT_${c}_01`, pack]);
    return `AC_${c}`;
  };
  if (bed.length) {
    const refs = bed.map(([t, i], k) => push('0001', k + 1, i, (id) => {
      const [l, x, y, z] = BED.find((b) => b[0] === t.bed);
      return `<audioChannelFormat audioChannelFormatID="${id}" audioChannelFormatName="RoomCentric${l}" typeLabel="0001" typeDefinition="DirectSpeakers">${l === 'LFE' ? '<frequency typeDefinition="lowPass">120</frequency>' : ''}<audioBlockFormat audioBlockFormatID="AB_${id.slice(3)}_00000001"><cartesian>1</cartesian><position coordinate="X">${x}</position><position coordinate="Y">${y}</position><position coordinate="Z">${z}</position><speakerLabel>RC_${l}</speakerLabel></audioBlockFormat></audioChannelFormat>`;
    }, 'AP_00011001'));
    pk.push(`<audioPackFormat audioPackFormatID="AP_00011001" audioPackFormatName="Bed" typeLabel="0001" typeDefinition="DirectSpeakers">${refs.map((r) => `<audioChannelFormatIDRef>${r}</audioChannelFormatIDRef>`).join('')}</audioPackFormat>`);
    ob.push(`<audioObject audioObjectID="AO_1001" audioObjectName="Bed &amp; co" start="00:00:00.00000" duration="${time(dur)}"><audioPackFormatIDRef>AP_00011001</audioPackFormatIDRef>${bed.map(([, i]) => `<audioTrackUIDRef>ATU_${hex(i + 1, 8)}</audioTrackUIDRef>`).join('')}</audioObject>`);
  }
  tracks.forEach((t, i) => {
    if (t.bed) return;
    const pack = `AP_0003${hex(0x1000 + i + 1, 4)}`;
    const ref = push('0003', i + 1, i, (id) => `<audioChannelFormat audioChannelFormatID="${id}" audioChannelFormatName="Obj ${i + 1}" typeLabel="0003" typeDefinition="Objects">${t.blocks.map((b, k) => `<audioBlockFormat audioBlockFormatID="AB_${id.slice(3)}_${hex(k + 1, 8)}" rtime="${time(b.t)}" duration="${time((t.blocks[k + 1]?.t ?? dur) - b.t)}"><cartesian>1</cartesian><position coordinate="X">${b.x}</position><position coordinate="Y">${b.y}</position><position coordinate="Z">${b.z}</position>${b.w || b.d || b.h ? `<width>${b.w}</width><depth>${b.d}</depth><height>${b.h}</height>` : ''}${b.gain != null ? `<gain>${b.gain}</gain>` : ''}<jumpPosition interpolationLength="${k ? (b.interp ?? interp) : 0}">1</jumpPosition></audioBlockFormat>`).join('')}</audioChannelFormat>`, pack);
    pk.push(`<audioPackFormat audioPackFormatID="${pack}" audioPackFormatName="o${i}" typeLabel="0003" typeDefinition="Objects"><audioChannelFormatIDRef>${ref}</audioChannelFormatIDRef></audioPackFormat>`);
    ob.push(`<audioObject audioObjectID="AO_${hex(0x1100 + i, 4)}" audioObjectName="Obj ${i + 1}" start="00:00:00.00000" duration="${time(dur)}"><audioPackFormatIDRef>${pack}</audioPackFormatIDRef><audioTrackUIDRef>ATU_${hex(i + 1, 8)}</audioTrackUIDRef></audioObject>`);
  });
  const ids = ob.map((o) => /AO_\w+/.exec(o)[0]);
  const axml = `<?xml version="1.0" encoding="UTF-8"?>\n<ebuCoreMain xmlns="urn:ebu:metadata-schema:ebuCore_2016"><coreMetadata><format><audioFormatExtended version="ITU-R_BS.2076-2"><audioProgramme audioProgrammeID="APR_1001" audioProgrammeName="Titre test" start="00:00:00.00000" end="${time(dur)}"><audioContentIDRef>ACO_1001</audioContentIDRef></audioProgramme><audioContent audioContentID="ACO_1001" audioContentName="c">${ids.map((i) => `<audioObjectIDRef>${i}</audioObjectIDRef>`).join('')}</audioContent>${ob.join('')}${pk.join('')}${ch.join('\n')}${st.join('')}${tr.join('')}${uid.join('')}</audioFormatExtended></format></coreMetadata></ebuCoreMain>`;
  const chna = new Uint8Array(4 + 40 * rows.length), cv = new DataView(chna.buffer);
  cv.setUint16(0, rows.length, true); cv.setUint16(2, rows.length, true);
  rows.forEach(([t, ...s], r) => {
    cv.setUint16(4 + 40 * r, t, true);
    let o = 6 + 40 * r;
    s.forEach((x, k) => { for (let j = 0; j < x.length; j++) chna[o + j] = x.charCodeAt(j); o += [12, 14, 11][k]; });
  });
  return wavBytes(tracks.map((t) => t.audio), { fs, riff, chunks: { axml, chna, ...(dbmd ? { dbmd } : {}) } });
}

// warp : 0 direct, 1 balance, 2 PLIIx, 3 standard ; modes : 0 off, 1 near, 2 far, 3 mid
export function dbmdBytes({ warp = 3, modes = [], trim = null } = {}) {
  const seg9 = new Uint8Array(168);
  seg9.set(new TextEncoder().encode('Test Renderer'), 32); seg9.set([5, 3, 1], 96); seg9[152] = warp;
  const seg10 = new Uint8Array(4 + 2 + 1 + 9 * 15 + 2 * modes.length), v = new DataView(seg10.buffer);
  v.setUint32(0, 0xf8726fbd, true); v.setUint16(4, modes.length, true);
  for (let c = 0; c < 9; c++) seg10[7 + 15 * c] = 1;
  if (trim) { seg10[22] = 0; v.setFloat32(23, trim.center, true); v.setFloat32(27, trim.surround, true); v.setFloat32(31, trim.height, true); }
  modes.forEach((m, i) => { seg10[7 + 135 + modes.length + i] = m; });
  const out = [1, 0, 0, 1];
  for (const [id, s] of [[9, seg9], [10, seg10]]) out.push(id, s.length & 255, s.length >> 8, ...s, 0);
  out.push(0);
  return Uint8Array.from(out);
}
