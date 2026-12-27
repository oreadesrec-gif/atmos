import { analyze } from './analyze.js';
import { blobReader } from './wav.js';

self.onmessage = async ({ data: { file, mode51 } }) => {
  try {
    let last = 0;
    const onProgress = (p) => { const t = performance.now(); if (t - last > 120) { last = t; self.postMessage({ progress: p }); } };
    self.postMessage({ result: await analyze(blobReader(file), { mode51, onProgress }) });
  } catch (e) {
    const gone = e?.name === 'NotReadableError' || e?.name === 'NotFoundError';
    self.postMessage({ error: gone ? 'Lecture impossible : fichier déplacé, modifié ou protégé.' : e?.message || String(e) });
  }
};
