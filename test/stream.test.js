import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analyze.js';
import { RenderStream, exportWav, wavHeader } from '../src/stream.js';
import { parseWav } from '../src/wav.js';
import { admBwf, wavBytes, dbmdBytes, memReader, noise } from './helpers.js';

const fs = 48000, n = fs * 4;
async function collect(s) {
  const out = [], views = [];
  let start = null;
  for (let c; (c = await s.next());) { start ??= c.start; views.push(c.view); c.out.forEach((d, i) => (out[i] ??= []).push(...d)); }
  return { start, out, views };
}
const maxDiff = (a, b, from = 0) => { let m = 0; for (let i = from; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
const open = (bytes) => new RenderStream().open(memReader(bytes));
const path = (s) => Array.from({ length: 40 }, (_, k) => ({ t: k / 10, x: Math.sin(k + s), y: Math.cos(k * 0.7 + s), z: k % 2, w: k % 5 ? 0 : 0.3, d: 0, h: 0, interp: k % 3 ? 0.005 : 0.1 }));
const tracks = [{ bed: 'L', audio: noise(n, 0.2, 1) }, { bed: 'LFE', audio: noise(n, 0.2, 2) }, { audio: noise(n, 0.2, 3), blocks: path(0) }, { audio: noise(n, 0.2, 4), blocks: path(2) }];
const dbmd = dbmdBytes({ warp: 2, modes: [3, 3, 1, 0], trim: { center: -1, surround: -2, height: -3 } });
const bytes = admBwf(tracks, { dbmd });

const ref = { bin: [[], []], 51: [[], [], [], [], [], []], 714: Array.from({ length: 12 }, () => []) };
await analyze(memReader(bytes), { onRender: ({ out51, out714, ears, len }) => {
  ears.forEach((b, i) => ref.bin[i].push(...b.slice(0, len)));
  out51.forEach((b, i) => ref[51][i].push(...b.slice(0, len)));
  out714.forEach((b, i) => ref[714][i].push(...b.slice(0, len)));
} });
// L'analyse range le LFE en dernier, l'écoute en quatrième.
const lfe4 = (a) => [...a.slice(0, 3), a[a.length - 1], ...a.slice(3, -1)];
const want = { bin: ref.bin, '5.1': lfe4(ref[51]), '7.1.4': lfe4(ref[714]) };

for (const mode of ['bin', '5.1', '7.1.4']) test(`écoute ${mode} : même signal que celui mesuré, et reprise fidèle`, async () => {
  const s = await open(bytes);
  s.configure({ mode }); s.seek(0);
  const all = await collect(s);
  assert.equal(all.out.length, want[mode].length);
  all.out.forEach((c, i) => { assert.equal(c.length, n); assert.ok(maxDiff(c, want[mode][i]) < 1e-6, `canal ${i}`); });
  assert.ok(all.out.every((c, i) => c.some((v) => v !== 0) || want[mode][i].every((v) => v === 0)));
  for (const k of [100, 187]) {
    s.seek((k * 768) / fs);
    const part = await collect(s);
    assert.equal(part.start, k * 768);
    // Aligné sur un bloc : identique une fois passée la réponse des filtres.
    part.out.forEach((c, i) => assert.ok(maxDiff(c, all.out[i].slice(k * 768), mode === 'bin' ? 1536 : 0) < 1e-6, `reprise ${k}, canal ${i}`));
  }
  s.seek(99);
  assert.equal(await s.next(), null);
});

test('stéréo Lo/Ro : coefficients Dolby, trims 5.1 appliqués, LFE écarté', async () => {
  const lv = { L: 0.1, R: 0.02, C: 0.2, LFE: 0.9, Lss: 0.03, Rss: 0.05, Lrs: 0.04, Rrs: 0.06 };
  const s = await open(admBwf(Object.entries(lv).map(([bed, a]) => ({ bed, audio: new Float32Array(fs).fill(a) }))));
  s.configure({ mode: '2.0' }); s.seek(0);
  const { out } = await collect(s);
  const t = 10 ** (-3 / 20); // trim automatique des surrounds
  assert.ok(Math.abs(out[0][5000] - (0.1 + Math.SQRT1_2 * (0.2 + 0.07 * t))) < 1e-5);
  assert.ok(Math.abs(out[1][5000] - (0.02 + Math.SQRT1_2 * (0.2 + 0.11 * t))) < 1e-5);
});

test('solo et mute : la somme des parties redonne le tout, positions conservées', async () => {
  for (const mode of ['bin', '7.1.4']) {
    const s = await open(bytes);
    const run = async (muted) => { s.configure({ mode, muted }); s.seek(0); return collect(s); };
    const [all, a, b] = [await run([]), await run([true, false, true, false]), await run([false, true, false, true])];
    all.out.forEach((c, i) => assert.ok(maxDiff(c, a.out[i].map((v, k) => v + b.out[i][k])) < 1e-5, `${mode} canal ${i}`));
    const pick = (r, k) => r.views.flatMap((v) => Array.from(v.sources).filter((_, i) => i % 4 === k));
    for (const k of [0, 1, 2]) assert.ok(maxDiff(pick(all, k), pick(a, k)) < 1e-6);
    assert.ok(a.views[1].sources[3] === 0 && all.views[1].sources[3] > 0.05);
  }
});

test("export WAV : relu à l'identique, écrêtage compté, RF64 au-delà de 4 Go", async () => {
  const save = async (cfg) => { const p = []; const info = await exportWav(memReader(bytes), cfg, (u) => p.push(u)); return { info, wav: new Uint8Array(Buffer.concat(p)) }; };
  const { info, wav } = await save({ mode: '7.1.4' });
  assert.equal(info.clipped, 0);
  const back = await open(wav); // un WAV 7.1.4 relu et rendu en 7.1.4 doit être inchangé
  assert.equal(back.scene.layout, '7.1.4'); assert.deepEqual(back.scene.warnings, []);
  assert.equal(back.scene.sources.map((s) => s.label).join(' '), 'L R C LFE Lrs Rrs Lss Rss Ltf Rtf Ltr Rtr'); // ordre WAVE-EX
  back.configure({ mode: '7.1.4' }); back.seek(0);
  (await collect(back)).out.forEach((c, i) => assert.ok(maxDiff(c, want['7.1.4'][i]) < 2e-7 + 1 / 8388608, `canal ${i}`));
  assert.ok((await save({ mode: 'bin', gain: 50 })).info.clipped > 0);
  for (const mode of ['5.1', '2.0']) assert.equal((await parseWav(memReader((await save({ mode })).wav))).fmt.mask, mode === '5.1' ? 0x3f : 3);
  const frames = 5e8, h = wavHeader(12, 96000, frames);
  const w = await parseWav({ size: h.length + frames * 36, read: async (o, l) => { const u = new Uint8Array(Math.min(l, 64)); u.set(h.subarray(o, o + l)); return u.subarray(0, l); } });
  assert.equal(w.container, 'RF64'); assert.equal(w.frames, frames);
});

test('écoute : un fichier stéréo passe tel quel', async () => {
  const c = [noise(n, 0.3, 1), noise(n, 0.3, 2)];
  const s = await open(wavBytes(c));
  s.configure({ mode: '7.1.4', muted: [true] }); s.seek(0);
  const { out } = await collect(s);
  assert.ok(out.length === 2 && maxDiff(out[0], c[0]) < 1e-6 && maxDiff(out[1], c[1]) < 1e-6);
});
