import { analyze } from './analyze.js';
import { BinauralStream } from './stream.js';
import { blobReader } from './wav.js';

const explain = (e) => (e?.name === 'NotReadableError' || e?.name === 'NotFoundError'
  ? 'Lecture impossible : fichier déplacé, modifié ou protégé.' : e?.message || String(e));

let stream = null, seq = 0;
let queue = Promise.resolve(); // les demandes d'écoute sont traitées dans l'ordre
let dead = false;

async function listen(data) {
  if (dead) return;
  if (data.open) stream = await new BinauralStream().open(blobReader(data.open));
  else if (data.seek != null) { seq = data.seq; stream.seek(data.seek); } else if (data.pull === seq) {
    const c = await stream.next();
    if (c) self.postMessage({ seq, ...c }, [c.left.buffer, c.right.buffer]); else self.postMessage({ seq });
  }
}

self.onmessage = async ({ data }) => {
  if (!data.file) {
    queue = queue.then(() => listen(data)).catch((e) => { dead = true; self.postMessage({ error: explain(e) }); });
    return;
  }
  try {
    let last = 0;
    const onProgress = (p) => { const t = performance.now(); if (t - last > 120) { last = t; self.postMessage({ progress: p }); } };
    self.postMessage({ result: await analyze(blobReader(data.file), { mode51: data.mode51, onProgress }) });
  } catch (e) { self.postMessage({ error: explain(e) }); }
};
