import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analyze.js';
import { exportWav } from '../src/stream.js';
import { observe, conclude } from '../src/learn.js';
import { LAWS } from '../src/panner.js';
import { admBwf, dbmdBytes, memReader, noise, rng } from './helpers.js';

const fs = 48000, sec = 14, n = fs * sec;
// Titres variés : beds, objets mobiles, quatre modes binauraux, dynamique par source.
function title(seed) {
  const r = rng(seed), u = () => r() * 2 - 1;
  const env = (a) => { const k = Array.from({ length: sec + 1 }, () => r() ** 2); return a.map((v, i) => v * k[Math.floor(i / fs)]); };
  const beds = ['L', 'R', 'C', 'LFE', 'Lss', 'Rss', 'Lrs', 'Rrs', 'Lts', 'Rts'];
  const tracks = [...beds.map((bed, i) => ({ bed, audio: env(noise(n, 0.15, seed * 50 + i)) })),
    ...Array.from({ length: 8 }, (_, i) => ({ audio: env(noise(n, 0.2, seed * 50 + 20 + i)), blocks: Array.from({ length: 14 }, (_, k) => ({ t: k, x: u(), y: u(), z: i % 2 ? r() : 0 })) }))];
  return admBwf(tracks, { dbmd: dbmdBytes({ modes: [...beds.map(() => 3), 0, 1, 2, 3, 0, 1, 2, 3] }) });
}
async function render(bytes, cfg) { const p = []; await exportWav(memReader(bytes), cfg, (u) => p.push(u)); return new Uint8Array(Buffer.concat(p)); }

const secret = { law: LAWS.findIndex((l) => l.beds && l.full === -1 && l.p === 2), bin: { off: 1.5, near: 0.5, mid: -1, far: -3 } };
const titles = [1, 2, 3].map(title);
const seen = await Promise.all(titles.slice(0, 2).map(async (t) => observe(memReader(t), {
  five: memReader(await render(t, { mode: '5.1', profile: secret })), bin: memReader(await render(t, { mode: 'bin', profile: secret })),
})));

test('apprentissage : retrouve la loi de trim et les niveaux binauraux, et prédit un titre nouveau', async () => {
  const p = conclude(seen);
  assert.equal(p.law, secret.law);
  for (const [m, v] of Object.entries(secret.bin)) assert.ok(Math.abs(p.bin[m] - v) < 0.1, `${m} ${p.bin[m]}`);
  assert.ok(p.five.blind < 0.02 && p.binaural.blind < 0.05, JSON.stringify(p));
  // Titre jamais vu, mesuré par la chaîne normale.
  const [got, want, before] = await Promise.all([p, secret, null].map((profile) => analyze(memReader(titles[2]), { profile })));
  assert.ok(Math.abs(got.m51.integrated - want.m51.integrated) < 0.02);
  assert.ok(Math.abs(got.binaural.integrated - want.binaural.integrated) < 0.05);
  assert.ok(Math.abs(before.m51.integrated - want.m51.integrated) > 0.1); // le profil sert à quelque chose
});

test('apprentissage partiel : un seul titre, un seul export', () => {
  assert.equal(seen[0].bin.modes.at(-1), 'lfe');
  const only5 = conclude([{ ...seen[0], bin: null }]), onlyB = conclude([{ ...seen[1], five: null }]);
  assert.equal(only5.law, secret.law); assert.equal(only5.bin, null); assert.equal(only5.five.blind, null);
  assert.equal(onlyB.law, null); assert.ok(Math.abs(onlyB.bin.far + 3) < 0.15);
});

test('à égalité, la loi documentée par défaut est gardée', async () => {
  const o = await observe(memReader(titles[0]), { five: memReader(await render(titles[0], { mode: '5.1' })) });
  const p = conclude([o]);
  assert.equal(p.law, 0); assert.ok(p.five.fit < 0.01 && p.five.rms < 0.01);
});

test('master sans trims écrits, et titre joué seulement à l’avant', async () => {
  const front = admBwf([{ bed: 'L', audio: noise(fs * 4, 0.1, 1) }, { bed: 'R', audio: noise(fs * 4, 0.1, 2) }]);
  const o = await observe(memReader(front), { five: memReader(await render(front, { mode: '5.1', profile: secret })) });
  assert.ok(o.five.every((e) => Number.isFinite(e.diff) && Math.abs(e.diff) < 0.01));
  const p = conclude([o]);
  assert.equal(p.law, 0); assert.equal(p.five.weak, true);
  assert.equal(conclude(seen).five.weak, false);
});
