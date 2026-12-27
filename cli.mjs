#!/usr/bin/env node
// Version ligne de commande : node cli.mjs fichier.wav [...] [--json]
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { analyze } from './src/analyze.js';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) { console.error('Usage : atmos-loudness fichier.wav [...] [--json]'); process.exit(2); }
const json = args.includes('--json');
const f = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-inf').padStart(7);
const all = [];
let failed = false;
if (!json) console.log('  5.1 LKFS  dBTP | 7.1.4 LKFS dBTP | binaural LKFS dBTP   titre');
for (const path of files) {
  const h = await open(path).catch((e) => { console.error(`${path} : ${e.message}`); return null; });
  if (!h) { failed = true; continue; }
  try {
    const reader = {
      size: (await h.stat()).size,
      read: async (off, len) => { const b = new Uint8Array(len); const { bytesRead } = await h.read(b, 0, len, off); return b.subarray(0, bytesRead); },
    };
    const r = await analyze(reader);
    all.push({ file: basename(path), ...r });
    if (!json) {
      const c = (m) => (m ? `${f(m.integrated)} ${f(m.truePeak)}` : '      –       –');
      console.log(`${c(r.m51)} | ${c(r.m714)} | ${c(r.binaural)}   ${basename(path)}${r.binaural.simulated ? '' : ' (stéréo/binaural mesuré)'}`);
      for (const w of r.warnings) console.log(`          ! ${w}`);
    }
  } catch (e) { failed = true; console.error(`${basename(path)} : ${e.message}`); } finally { await h.close(); }
}
if (json) console.log(JSON.stringify(all, (k, v) => (v instanceof Float64Array ? [...v] : v === -Infinity ? null : v), 1));
process.exitCode = failed ? 1 : 0;
