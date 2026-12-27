import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analyze.js';
import { Meter, integrated } from '../src/loudness.js';
import { Binaural } from '../src/binaural.js';
import { gains51 } from '../src/panner.js';
import { parseTime, roomToPolar, polarToRoom } from '../src/adm.js';
import { admBwf, wavBytes, dbmdBytes, memReader, noise, sine } from './helpers.js';

const fs = 48000;
const near = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} obtenu ${a}, attendu ${b} ±${tol}`);
const dB = (v) => 10 ** (v / 20);
const tone = (sec, db, rate = fs) => sine(rate * sec, 1000, dB(db), rate);
const run = (bytes, o) => analyze(memReader(bytes), o);
const measure = (chans, w, rate = fs) => {
  const m = new Meter(rate, w.map(String), w);
  for (let i = 0; i < chans[0].length; i += 1000) m.process(chans.map((c) => Float32Array.from(c.subarray(i, i + 1000))), Math.min(1000, chans[0].length - i));
  return m.result();
};
const concat = (...a) => Float64Array.from(a.flatMap((x) => [...x]));

test('EBU Tech 3341 : sinus stéréo de référence, 44,1 / 48 / 96 kHz', () => {
  for (const rate of [44100, 48000, 96000]) {
    const r = measure([tone(20, -23, rate), tone(20, -23, rate)], [1, 1], rate);
    near(r.integrated, -23, 0.1); near(r.maxM, -23, 0.1); near(r.maxS, -23, 0.1); near(r.lra, 0, 0.1);
  }
});

test('EBU Tech 3341 cas 3 à 5 : fenêtrage absolu et relatif', () => {
  const seq = (...p) => { const s = concat(...p.map(([d, l]) => tone(d, l))); return measure([s, s], [1, 1]).integrated; };
  near(seq([10, -36], [60, -23], [10, -36]), -23, 0.1, 'cas 3');
  near(seq([10, -72], [10, -36], [60, -23], [10, -36], [10, -72]), -23, 0.1, 'cas 4');
  near(seq([20, -26], [20.1, -20], [20, -26]), -23, 0.1, 'cas 5');
});

test('EBU Tech 3341 cas 6 : pondération 5.1, LFE exclu', () => {
  const c = [-28, -28, -24, -30, -30].map((l) => tone(10, l));
  near(measure([...c, tone(10, 0)], [1, 1, 1, 1.41, 1.41, 0]).integrated, -23, 0.1);
});

test('EBU Tech 3342 : LRA', () => {
  const s = concat(tone(20, -20), tone(20, -30));
  near(measure([s, s], [1, 1]).lra, 10, 1);
});

test('EBU Tech 3341 cas 15 à 19 : true peak entre échantillons', () => {
  for (const [f, ph, a, want] of [[fs / 4, 0, 0.5, -6], [fs / 4, 45, 0.5, -6], [fs / 6, 60, 0.5, -6], [fs / 8, 67.5, 0.5, -6], [fs / 4, 45, 1.41, 3]]) {
    const n = fs / 10, s = sine(n, f, a, fs, (ph * Math.PI) / 180);
    for (let i = 0; i < 500; i++) { s[i] *= i / 500; s[n - 1 - i] *= i / 500; }
    const p = measure([s], [1]).truePeak;
    assert.ok(p <= want + 0.2 && p >= want - 0.4, `${f} Hz : ${p}`);
  }
});

test('loudness d’album : blocs mis en commun', () => {
  const a = measure([tone(10, -20)], [1]).hops, b = measure([tone(10, -20)], [1]).hops;
  near(integrated([a, b]), integrated([a]), 0.01);
  assert.equal(integrated([new Float64Array(50)]), -Infinity);
});

const n5 = fs * 5;
const obj = (b, amp = 0.2, seed = 3) => ({ audio: noise(n5, amp, seed), blocks: b });
const at = (x, y, z, o = {}) => ({ t: 0, x, y, z, ...o });

test('ADM : bed, objet et métadonnées Dolby', async () => {
  const labels = ['L', 'R', 'C', 'LFE', 'Lss', 'Rss', 'Lrs', 'Rrs', 'Lts', 'Rts'];
  const tr = [...labels.map((bed, i) => ({ bed, audio: noise(n5, 0.05, i + 1) })), obj([at(0, 1, 0)])];
  const r = await run(admBwf(tr, { dbmd: dbmdBytes({ warp: 0, modes: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1] }) }));
  assert.equal(r.meta.bedChannels, 10); assert.equal(r.meta.objects, 1);
  assert.equal(r.meta.tool, 'Test Renderer 5.3.1'); assert.equal(r.mode51, 'direct');
  assert.deepEqual(r.meta.binaural, { mid: 9, near: 1 });
  assert.equal(r.meta.programme, 'Titre test');
  assert.deepEqual(r.warnings.filter((w) => !w.startsWith('Trims')), []);
  assert.equal(r.sources[10].name, 'Obj 11');
  assert.deepEqual(r.sources.slice(0, 10).map((s) => s.label), ['L', 'R', 'C', 'LFE', 'Lss', 'Rss', 'Lrs', 'Rrs', 'Ltm', 'Rtm']);
});

test('objet au centre avant = canal C ; objet latéral = +1,5 dB, −3 dB de trim en 5.1', async () => {
  const c = await run(admBwf([obj([at(0, 1, 0)])]));
  const s = await run(admBwf([obj([at(-1, 0, 0)])]));
  near(s.m51.integrated - c.m51.integrated, 1.49 - 3, 0.02);
  near(s.m714.integrated - c.m714.integrated, 1.49, 0.02);
  const h = await run(admBwf([obj([at(-1, 1, 1)])]));
  near(h.m714.integrated, c.m714.integrated, 0.02, 'plafond pondéré à 0 dB');
});

test('modes de downmix 5.1', () => {
  const side = { x: -1, y: 0, z: 0, w: 0, d: 0, h: 0 }, half = { ...side, y: -0.5 };
  const g = (b, m, t, by) => gains51(b, m, t, by).map((v) => +v.toFixed(3));
  assert.deepEqual(g(side, 'standard'), [0, 0, 0, 1, 0]);
  assert.deepEqual(g(side, 'balance'), [0, 0, 0, 1, 0]);
  assert.deepEqual(g(side, 'direct'), [0.707, 0, 0, 0.707, 0]);
  near(g(half, 'standard')[3], Math.SQRT2, 0.001);
  const trim = { auto: false, center: 0, surround: -3, height: -6 };
  near(gains51({ ...side, z: 1 }, 'standard', trim)[3], dB(-6), 1e-6, 'maximum des deux trims, pas leur somme');
  near(gains51({ ...side, z: 0 }, 'standard', trim)[3], dB(-3), 1e-6);
  near(gains51({ ...side, z: 0 }, 'standard', { auto: true })[3], dB(-3), 1e-6, 'automatique = −3 dB');
  near(gains51({ ...side, x: 0, y: 1, z: 0 }, 'standard', { auto: true })[2], 1, 1e-6, "à l'écran : pas de trim");
  near(gains51({ ...side, z: 1 }, 'standard', trim, true)[3], 1, 1e-6, 'trim ignoré pour cet objet');
});

test('choix du downmix et trims lus dans le fichier', async () => {
  const t = [obj([at(-1, 0, 0)])];
  const m = async (d, o) => (await run(admBwf(t, { dbmd: dbmdBytes(d) }), o)).m51.integrated;
  const std = await m({ warp: 3, modes: [3] });
  near(await m({ warp: 3, modes: [3], trim: { center: 0, surround: 0, height: 0 } }), std + 3, 0.01);
  near(await m({ warp: 3, modes: [3], trim: { center: 0, surround: -6, height: 0 } }), std - 3, 0.01);
  const dir = await m({ warp: 0, modes: [3] });
  assert.ok(dir < std - 0.3);
  near(await m({ warp: 0, modes: [3] }, { mode51: 'standard' }), std, 1e-9);
});

test('gain, mouvement et gain par bloc', async () => {
  const c = await run(admBwf([obj([at(0, 1, 0)])]));
  const g = await run(admBwf([obj([at(0, 1, 0, { gain: 0.5 })])]));
  near(g.m51.integrated, c.m51.integrated - 6.02, 0.01);
  near(g.binaural.integrated, c.binaural.integrated - 6.02, 0.01);
});

test('binaural : convolution identique au calcul direct, continuité entre blocs', () => {
  for (const [rate, r] of [[48000, 1], [96000, 2]]) {
    const b = new Binaural(rate);
    const x = noise(b.block * 4, 0.5, 5), route = b.route({}, { x: -1, y: 1, z: 0, w: 0, d: 0, h: 0, gain: 1 });
    const imp = new Binaural(rate), hL = [];
    for (let k = 0; k < 4; k++) { const d = new Float32Array(b.block); if (!k) d[0] = 1; imp.add(d, route, route); hL.push(...imp.render()[0]); }
    const got = [];
    for (let k = 0; k < 4; k++) { b.add(x.subarray(k * b.block, (k + 1) * b.block), route, route); got.push(...b.render()[0]); }
    for (let i = 0; i < got.length; i += 37) { let s = 0; for (let j = 0; j <= Math.min(i, 300 * r); j++) s += hL[j] * x[i - j]; near(got[i], s, 2e-4); }
  }
});

test('binaural : gauche/droite, mode Off, LFE, taille', async () => {
  const pk = async (b, modes) => { const r = await run(admBwf([obj(b)], { dbmd: dbmdBytes({ modes: [modes] }) })); return [r.binaural, r.binaural.peaks.map((p) => p.db)]; };
  const [l, lp] = await pk([at(-1, 0, 0)], 3);
  assert.ok(lp[0] > lp[1] + 5, 'source à gauche plus forte à gauche');
  const [, op] = await pk([at(-1, 0, 0)], 0);
  assert.ok(op[1] < -200, 'Off : panoramique stéréo pur');
  const [p] = await pk([at(0, 1, 0)], 3), [s] = await pk([at(0, 1, 0, { w: 0.4, d: 0.4, h: 0.4 })], 3);
  near(s.integrated, p.integrated, 2, 'la taille ne change pas fortement le niveau');
  assert.ok(l.simulated);
});

test('96 kHz ≈ 48 kHz', async () => {
  const mk = (rate) => admBwf([{ audio: sine(rate * 4, 1000, 0.2, rate), blocks: [at(-1, 1, 0)] }], { fs: rate });
  const a = await run(mk(48000)), b = await run(mk(96000));
  near(a.m51.integrated, b.m51.integrated, 0.05); near(a.binaural.integrated, b.binaural.integrated, 0.05);
});

test('WAV multicanal, stéréo mesurée telle quelle, RF64, flottant', async () => {
  const c = Array.from({ length: 12 }, (_, i) => noise(n5, 0.05, i + 1));
  const w12 = await run(wavBytes(c, { riff: 'RF64' })), direct = measure(c, [1, 1, 1, 0, 1.41, 1.41, 1, 1, 1, 1, 1, 1]);
  near(w12.m714.integrated, direct.integrated, 0.01);
  const six = await run(wavBytes(c.slice(0, 6), { float: true }));
  near(six.m51.integrated, measure(c.slice(0, 6), [1, 1, 1, 0, 1.41, 1.41]).integrated, 0.01);
  assert.equal(six.m714, null);
  const st = await run(wavBytes(c.slice(0, 2)));
  assert.equal(st.m51, null); assert.equal(st.binaural.simulated, false);
  near(st.binaural.integrated, measure(c.slice(0, 2), [1, 1]).integrated, 0.01);
});

test('silence et fichiers invalides', async () => {
  const r = await run(wavBytes(Array.from({ length: 6 }, () => new Float32Array(n5))));
  assert.equal(r.m51.integrated, -Infinity); assert.equal(r.m51.truePeak, -Infinity);
  await assert.rejects(run(new Uint8Array(100)), /pas un fichier WAV/);
  await assert.rejects(run(wavBytes([1, 2, 3].map(() => new Float32Array(n5)))), /disposition inconnue/);
  await assert.rejects(run(wavBytes([0, 1].map(() => new Float32Array(100)))), /trop court/);
  const cut = await run(wavBytes([1, 2].map((s) => noise(n5, 0.1, s))).slice(0, 44 + 6 * fs * 2));
  near(cut.duration, 2, 0.001); assert.match(cut.warnings[0], /tronqué/);
});

test('temps ADM et géométrie', () => {
  assert.equal(parseTime('00:01:00.50000', fs), 60.5 * fs);
  assert.equal(parseTime('00:00:01.24000S48000', fs), 1.5 * fs);
  assert.deepEqual(roomToPolar(-1, 1, 0), [30, 0]); assert.deepEqual(roomToPolar(1, 0, 0), [-90, 0]);
  assert.deepEqual(roomToPolar(-1, -1, 0), [135, 0]); near(roomToPolar(-1, 0, 1)[1], 45, 1e-9);
  polarToRoom(30, 0).forEach((v, i) => near(v, [-1, 1, 0][i], 1e-9));
});
