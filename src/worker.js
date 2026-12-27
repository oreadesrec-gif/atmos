import { analyze } from './analyze.js';
import { RenderStream, exportWav } from './stream.js';
import { observe, conclude } from './learn.js';
import { blobReader } from './wav.js';

const explain = (e) => (e?.name === 'NotReadableError' || e?.name === 'NotFoundError'
  ? 'Lecture impossible : fichier déplacé, modifié ou protégé.' : e?.message || String(e));

// --- Écoute : plusieurs fichiers peuvent rester ouverts (master, exports à comparer).
const streams = new Map();
let current = null, latest = 0;
let queue = Promise.resolve(); // les demandes sont traitées dans l'ordre

async function listen({ render, pull }) {
  if (render) {
    if (render.seq !== latest) return; // un réglage plus récent attend déjà
    current = streams.get(render.id);
    if (!current) streams.set(render.id, (current = await new RenderStream().open(blobReader(render.file))));
    current.configure(render);
    current.seek(render.at);
  } else if (pull === latest) {
    const c = await current.next();
    if (c) self.postMessage({ seq: pull, ...c }, [...c.out.map((b) => b.buffer), c.view.sources.buffer, c.view.out.buffer]);
    else self.postMessage({ seq: pull });
  }
}

let last = 0;
const onProgress = (p) => { const t = performance.now(); if (t - last > 120) { last = t; self.postMessage({ progress: p }); } };

// Les octets sont versés par tranches dans des Blob, que le navigateur peut garder sur disque.
async function render({ file, ...config }) {
  const blobs = [];
  let part = [], size = 0;
  const flush = () => { if (part.length) blobs.push(new Blob(part)); part = []; size = 0; };
  const info = await exportWav(blobReader(file), config, (u) => { part.push(u); size += u.length; if (size > 3.2e7) flush(); }, onProgress);
  flush();
  return { ...info, blob: new Blob(blobs, { type: 'audio/wav' }) };
}

self.onmessage = async ({ data }) => {
  if (data.render || data.pull) {
    if (data.render) latest = data.render.seq;
    queue = queue.then(() => listen(data)).catch((e) => self.postMessage({ error: explain(e) }));
    return;
  }
  try {
    if (data.learn) {
      const { file, five, bin, mode51 } = data.learn;
      self.postMessage({ seen: await observe(blobReader(file), { five: five && blobReader(five), bin: bin && blobReader(bin), mode51 }, onProgress) });
      return;
    }
    if (data.conclude) { self.postMessage({ profile: conclude(data.conclude) }); return; }
    self.postMessage(data.export ? { done: await render(data.export) }
      : { result: await analyze(blobReader(data.file), { mode51: data.mode51, profile: data.profile, onProgress }) });
  } catch (e) { self.postMessage({ error: explain(e) }); }
};
