// Assemble l'application en un seul fichier HTML autonome (dist/atmos-loudness.html).
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const bundle = async (entry, define = {}) =>
  (await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8', define })).outputFiles[0].text;

const worker = await bundle('src/worker.js');
const app = await bundle('src/app.js', { __WORKER__: JSON.stringify(worker) });
let html = await readFile('src/index.html', 'utf8');
const font = (await readFile('src/manrope.woff2')).toString('base64');
const css = (await readFile('src/style.css', 'utf8')).replace('__FONT__', () => font);
html = html.replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => app.replace(/<\/script/gi, '<\\/script'));
await mkdir('dist', { recursive: true });
await writeFile('dist/atmos-loudness.html', html);
console.log(`dist/atmos-loudness.html : ${(html.length / 1024).toFixed(0)} Ko`);
