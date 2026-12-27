import test from 'node:test';
import assert from 'node:assert/strict';
import { titleKey, verdict, pair, binauralOf, calibration, fiveOf, check51, album, table, toCsv, fmt, binauralModes } from '../src/report.js';

const m = (i, tp = -3) => ({ integrated: i, truePeak: tp, maxM: i, maxS: i, lra: 5, peaks: [], hops: new Float64Array(100).fill(10 ** ((i + 0.691) / 10)) });
const atmos = (id, name, i, b) => ({ id, name, result: { m51: m(i), m714: m(i - 1), mode51: 'standard', duration: 60, binaural: { ...m(b), simulated: true } } });
const stereo = (id, name, b) => ({ id, name, result: { m51: null, m714: null, mode51: null, duration: 60, binaural: { ...m(b), simulated: false } } });

test('clé de titre : suffixes techniques retirés', () => {
  const k = titleKey('03 Été_ADM.wav');
  for (const n of ['03 Été_Binaural.wav', '03 Été - Dolby Atmos Master.wav', '03_Été_BIN_48k.wav', '03 Été (Headphones).wav', '03 Été_BIN.wav', '03 Été_ADM_BIN.wav']) assert.equal(titleKey(n), k, n);
  assert.notEqual(titleKey('04 Été.wav'), k);
  assert.equal(titleKey('Robin.wav'), 'robin');
});

test('verdict au dixième, comme affiché', () => {
  assert.equal(verdict(m(-17.96), -18, -1).ok, true);
  assert.equal(verdict(m(-17.94), -18, -1).ok, false);
  const v = verdict(m(-17, 0.5), -18, -1);
  assert.equal(v.gain, -1.5); assert.match(v.text, /Trop fort de 1,0 LU · True peak dépassé de 1,5 dB/);
  assert.equal(verdict(m(-Infinity), -18, -1).ok, false);
});

test('association, estimation décalée et calibration', () => {
  const items = [atmos(1, 'A_ADM.wav', -18, -19), stereo(2, 'A_Binaural.wav', -16), atmos(3, 'B_ADM.wav', -20, -21), stereo(4, 'Autre.wav', -10)];
  const { refs, taken } = pair(items);
  assert.equal(refs.get(1).id, 2); assert.ok(!refs.has(3)); assert.deepEqual([...taken], [2]);
  assert.deepEqual(calibration([items[0], items[2]], refs), { offset: 3, count: 1, spread: 0 });
  assert.equal(binauralOf(items[0], refs, 3).integrated, -16);
  assert.equal(binauralOf(items[2], refs, 3).integrated, -18);
  const al = album(items, refs, 3);
  assert.equal(al.loudest.id, 1); assert.ok(al.estimated); assert.ok(Math.abs(al.m51 + 18.9) < 0.1);
  items[0].ref = 'none'; assert.ok(!pair(items).refs.has(1));
  items[2].ref = 4; assert.equal(pair(items).refs.get(3).id, 4);
});

test('CSV : séparateur, guillemets, formules neutralisées, erreurs', () => {
  const items = [atmos(1, '=1+1;"x".wav', -18, -19), { id: 2, name: 'z.wav', error: 'illisible' }];
  const csv = toCsv(table(items, pair(items).refs, { target: -18, tpMax: -1, offset: 0 }));
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 3); assert.ok(lines[1].startsWith(`"'=1+1;""x"".wav";1:00;`)); assert.match(lines[2], /Erreur : illisible$/);
  assert.equal(fmt(-18), '−18,0'); assert.equal(fmt(-Infinity), '−∞'); assert.equal(fmt(-0.04, true), '+0,0');
});

test('exports Dolby et Apple du même titre tenus séparés ; downmix et estimations écartés', () => {
  const items = [atmos(1, 'A_ADM.wav', -18, -19), stereo(2, 'A_Binaural.wav', -16), stereo(3, 'A_Apple.wav', -14), stereo(4, 'A_Stereo-LoRo.wav', -12), stereo(5, 'A_Binaural-estime.wav', -19), stereo(6, 'A_2.0.wav', -12), atmos(7, 'B_ADM.wav', -18, -19), stereo(8, 'B Logic Spatial.wav', -15)];
  const { refs, apple, taken } = pair(items);
  assert.equal(refs.get(1).id, 2); assert.equal(apple.get(1).id, 3); assert.equal(apple.get(7).id, 8);
  assert.ok(!refs.has(7)); assert.deepEqual([...taken].sort(), [2, 3, 8]);
  assert.equal(calibration([items[0], items[6]], refs).offset, 3);
  assert.match(table(items, refs, { target: -18, tpMax: -1, offset: 0 })[1].join('|'), /mesuré \(A_Binaural\.wav\)\|\|-14,0\|-3,0/);
});

test('re-render 5.1 du Renderer : fait foi, écart affiché, nos propres exports écartés', () => {
  const adm = (...a) => { const i = atmos(...a); Object.assign(i.result, { kind: 'adm', layout: 'Atmos' }); return i; };
  const five = (id, name, i) => ({ id, name, result: { kind: 'channels', layout: '5.1', m51: m(i), m714: null, mode51: 'standard', duration: 60, binaural: { ...m(i), simulated: true } } });
  const items = [adm(1, 'A_ADM.wav', -18, -19), five(2, 'A_5.1.wav', -18.6), stereo(3, 'A_BIN.wav', -16), adm(4, 'B_ADM.wav', -17, -19), five(5, 'B_ADM_5.1-appli.wav', -17), five(6, 'Autre 5.1.wav', -20)];
  const { real51, taken, refs } = pair(items);
  assert.deepEqual([...real51].map(([k, v]) => [k, v.id]), [[1, 2]]); assert.deepEqual([...taken].sort(), [2, 3]); assert.equal(refs.get(1).id, 3);
  const c = check51(items, real51); assert.equal(c.count, 1); assert.ok(Math.abs(c.min - 0.6) < 1e-9);
  assert.equal(fiveOf(items[0], real51).integrated, -18.6);
  assert.equal(album(items, refs, 0).count, 4);
  const rows = table(items, refs, { target: -18, tpMax: -1, offset: 0 });
  assert.equal(rows.length, 5); assert.ok(rows.every((r) => r.length === rows[0].length)); assert.match(rows[1].join('|'), /Renderer \(A_5\.1\.wav\)\|-18,6/);
});

test('modes binauraux du fichier : comptés et nommés, absence d’indication signalée', () => {
  const s = (name, binaural, x = {}) => ({ kind: 'object', name, binaural, lfe: false, ...x });
  const r = { kind: 'adm', sources: [s('', 'mid', { kind: 'bed', label: 'L' }), s('', null, { kind: 'bed', label: 'LFE', lfe: true }), s('Voix', 'near'), s('Pad', 'far'), s('Chœur', null)] };
  const m = binauralModes(r);
  assert.equal(m.text, '1 Near, 1 Mid, 1 Far, 1 non indiqué, traité en Mid');
  assert.deepEqual(m.groups.map((g) => g.names), [['Voix'], ['bed L'], ['Pad'], ['Chœur']]);
  assert.equal(binauralModes({ kind: 'channels' }), null);
});
