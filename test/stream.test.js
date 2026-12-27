import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analyze.js';
import { BinauralStream } from '../src/stream.js';
import { admBwf, wavBytes, dbmdBytes, memReader, noise } from './helpers.js';

const fs = 48000, n = fs * 4;
const collect = async (s) => { const l = [], r = []; let start = null; for (let c; (c = await s.next());) { start ??= c.start; l.push(...c.left); r.push(...c.right); } return { start, l, r }; };
const maxDiff = (a, b, from) => { let m = 0; for (let i = from; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

test("écoute : même signal que celui mesuré, et reprise fidèle à n'importe quel instant", async () => {
  const path = (s) => Array.from({ length: 40 }, (_, k) => ({ t: k / 10, x: Math.sin(k + s), y: Math.cos(k * 0.7 + s), z: k % 2, w: k % 5 ? 0 : 0.3, d: 0, h: 0, interp: k % 3 ? 0.005 : 0.1 }));
  const bytes = admBwf([{ bed: 'L', audio: noise(n, 0.2, 1) }, { bed: 'LFE', audio: noise(n, 0.2, 2) }, { audio: noise(n, 0.2, 3), blocks: path(0) }, { audio: noise(n, 0.2, 4), blocks: path(2) }], { dbmd: dbmdBytes({ modes: [3, 3, 1, 0] }) });
  const ref = [];
  await analyze(memReader(bytes), { onRender: ({ ears, len }) => ref.push(...ears[0].slice(0, len)) });
  const s = await new BinauralStream().open(memReader(bytes));
  const all = await collect(s);
  assert.equal(all.l.length, n);
  assert.ok(maxDiff(all.l, ref, 0) < 1e-6);
  // Aligné sur un bloc, le signal est identique une fois passée la réponse des filtres.
  for (const k of [100, 187]) {
    const t = (k * 768) / fs;
    s.seek(t);
    const part = await collect(s);
    assert.equal(part.start, k * 768);
    assert.ok(maxDiff(part.l, all.l.slice(k * 768), 1536) < 1e-6, `reprise à ${t} s`);
  }
  s.seek(99);
  assert.equal(await s.next(), null);
});

test('écoute : un fichier stéréo passe tel quel', async () => {
  const c = [noise(n, 0.3, 1), noise(n, 0.3, 2)];
  const { l, r } = await collect(await new BinauralStream().open(memReader(wavBytes(c))));
  assert.ok(maxDiff(l, c[0], 0) < 1e-6 && maxDiff(r, c[1], 0) < 1e-6);
});
