// Bloc « dbmd » : métadonnées Dolby absentes de l'ADM (downmix 5.1, trims,
// mode binaural par objet). Structure d'après la lecture qu'en fait MediaInfo.

export const DOWNMIX_51 = ['direct', 'balance', 'plii', 'standard'];
export const BINAURAL_MODES = ['off', 'near', 'far', 'mid'];

export function parseDbmd(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  const meta = { downmix51: null, tool: null, trim51: null, binaural: [], trimBypass: [] };
  if (b.length < 4) return meta;
  let p = 4;
  while (p + 3 <= b.length) {
    const id = b[p];
    if (!id) break;
    const size = v.getUint16(p + 1, true);
    const o = p + 3;
    const end = Math.min(o + size, b.length);
    if (id === 9 && end - o >= 152) {
      const name = new TextDecoder().decode(b.subarray(o + 32, o + 96)).replace(/\0[\s\S]*$/, '').trim();
      if (name) meta.tool = `${name} ${b[o + 96]}.${b[o + 97]}.${b[o + 98]}`;
      // 32 + 64 + 3 + 12 + 1 + 6 + 21 + 1 + 12 = 152
      if (end > o + 152) meta.downmix51 = DOWNMIX_51[b[o + 152] & 7] ?? null;
    } else if (id === 10 && end - o >= 7 && v.getUint32(o, true) === 0xf8726fbd) {
      parseSupplemental(b, v, o + 4, end, meta);
    }
    p = o + size + 1;
  }
  return meta;
}

function parseSupplemental(b, v, o, end, meta) {
  const count = v.getUint16(o, true);
  let p = o + 3;
  for (let cfg = 0; cfg < 9; cfg++, p += 15) {
    if (p + 15 > end) return;
    if (cfg !== 1) continue; // 1 = 5.1
    if (b[p] & 1) meta.trim51 = { auto: true };
    else {
      const bal = (x) => ((x & 127) / 127) * (x & 128 ? -1 : 1);
      meta.trim51 = {
        auto: false,
        center: v.getFloat32(p + 1, true),
        surround: v.getFloat32(p + 5, true),
        height: v.getFloat32(p + 9, true),
        balance: bal(b[p + 13]) !== 0 || bal(b[p + 14]) !== 0,
      };
    }
  }
  if (p + 2 * count > end) return;
  for (let i = 0; i < count; i++) meta.trimBypass.push((b[p + i] & 3) === 1);
  for (let i = 0; i < count; i++) meta.binaural.push(BINAURAL_MODES[b[p + count + i] & 7] ?? null);
}
