// Lecture de conteneurs WAV / RF64 / BW64 par accès aléatoire (les masters
// Atmos dépassent couramment 4 Go : rien n'est chargé entièrement en mémoire).
//
// « reader » = { size, read(offset, length) -> Promise<Uint8Array> }

const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
const MAX_META = 1 << 29;

export function blobReader(blob) {
  return {
    size: blob.size,
    read: async (off, len) => new Uint8Array(await blob.slice(off, off + len).arrayBuffer()),
  };
}

export async function parseWav(reader) {
  const head = await reader.read(0, 12);
  if (head.length < 12) throw new Error('Fichier vide ou tronqué.');
  const riff = ascii(head, 0, 4);
  if (!['RIFF', 'RF64', 'BW64'].includes(riff) || ascii(head, 8, 4) !== 'WAVE')
    throw new Error("Ce n'est pas un fichier WAV / BWF / ADM BWF.");

  const out = { container: riff, chunks: {} };
  let ds64 = null;
  let pos = 12;
  while (pos + 8 <= reader.size) {
    const h = await reader.read(pos, 8);
    if (h.length < 8) break;
    const id = ascii(h, 0, 4);
    let size = new DataView(h.buffer, h.byteOffset, 8).getUint32(4, true);
    if (size === 0xffffffff && ds64) size = id === 'data' ? ds64.data : (ds64.table[id] ?? size);
    const body = pos + 8;
    const avail = Math.min(size, reader.size - body);

    if (id === 'data') {
      if (!out.data) out.data = { offset: body, size: avail, truncated: avail < size };
    } else if (['ds64', 'fmt ', 'chna', 'axml', 'bxml', 'dbmd', 'bext'].includes(id)) {
      if (avail > MAX_META) throw new Error(`Bloc « ${id} » trop volumineux.`);
      const b = await reader.read(body, avail);
      if (id === 'ds64') ds64 = parseDs64(b);
      else if (id === 'fmt ') out.fmt = parseFmt(b);
      else out.chunks[id] = b;
    }
    pos = body + size + (size & 1);
  }
  if (!out.fmt) throw new Error('En-tête WAV invalide : bloc « fmt » absent.');
  if (!out.data) throw new Error('Aucune donnée audio (bloc « data » absent).');
  const f = out.fmt;
  const ok = (f.format === 1 && [16, 24, 32].includes(f.bits)) || (f.format === 3 && [32, 64].includes(f.bits));
  if (!ok || !f.channels || f.blockAlign !== (f.channels * f.bits) / 8 || !f.sampleRate)
    throw new Error(`Format audio non pris en charge (code ${f.format}, ${f.bits} bits, ${f.channels} canaux).`);
  out.frames = Math.floor(out.data.size / f.blockAlign);
  return out;
}

function parseDs64(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  const r = { data: Number(v.getBigUint64(8, true)), table: {} };
  const n = b.length >= 28 ? v.getUint32(24, true) : 0;
  for (let i = 0, o = 28; i < n && o + 12 <= b.length; i++, o += 12)
    r.table[ascii(b, o, 4)] = Number(v.getBigUint64(o + 4, true));
  return r;
}

function parseFmt(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  let format = v.getUint16(0, true);
  let mask = 0;
  if (format === 0xfffe && b.length >= 26) {
    mask = v.getUint32(20, true);
    format = v.getUint16(24, true);
  }
  return {
    format, mask,
    channels: v.getUint16(2, true),
    sampleRate: v.getUint32(4, true),
    blockAlign: v.getUint16(12, true),
    bits: v.getUint16(14, true),
  };
}

export function parseChna(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  const str = (o, n) => ascii(b, o, n).replace(/\0+$/, '').trim();
  const list = [];
  for (let o = 4; o + 40 <= b.length; o += 40) {
    const track = v.getUint16(o, true);
    if (track) list.push({ track, uid: str(o + 2, 12), trackRef: str(o + 14, 14), packRef: str(o + 28, 11) });
  }
  return list;
}

// Désentrelace `frames` trames vers out[canal] ; ne décode que les canaux de `wanted`.
export function decode(bytes, fmt, frames, wanted, out) {
  const { channels, bits, format } = fmt;
  const step = fmt.blockAlign;
  if (bits === 24) {
    const k = 1 / 2147483648;
    for (const c of wanted) {
      const d = out[c];
      for (let i = 0, p = c * 3; i < frames; i++, p += step)
        d[i] = ((bytes[p] << 8) | (bytes[p + 1] << 16) | (bytes[p + 2] << 24)) * k;
    }
    return;
  }
  const n = frames * channels;
  const T = format === 3 ? (bits === 64 ? Float64Array : Float32Array) : bits === 16 ? Int16Array : Int32Array;
  const src = bytes.byteOffset % T.BYTES_PER_ELEMENT
    ? new T(bytes.slice(0, n * T.BYTES_PER_ELEMENT).buffer)
    : new T(bytes.buffer, bytes.byteOffset, n);
  const k = format === 3 ? 1 : bits === 16 ? 1 / 32768 : 1 / 2147483648;
  for (const c of wanted) {
    const d = out[c];
    for (let i = 0, p = c; i < frames; i++, p += channels) d[i] = src[p] * k;
  }
}
