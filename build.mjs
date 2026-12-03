// Bundles src/ into a single self-contained HTML file: party-line.html
import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const dev = process.argv.includes('--dev');

async function buildOnce() {
  const t0 = Date.now();
  const js = await esbuild.build({
    entryPoints: ['src/main.js'],
    bundle: true,
    format: 'iife',
    minify: !dev,
    sourcemap: dev ? 'inline' : false,
    target: ['es2020'],
    write: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const css = fs.readFileSync('src/ui/style.css', 'utf8');
  const tpl = fs.readFileSync('src/index.html', 'utf8');
  const code = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = tpl
    .replace('/*__CSS__*/', () => css)
    .replace('/*__JS__*/', () => code);
  fs.writeFileSync('party-line.html', html);
  console.log(`built party-line.html (${(html.length / 1024).toFixed(0)} KB) in ${Date.now() - t0} ms`);
}

if (watch) {
  const run = () => buildOnce().catch(e => console.error(e.message));
  await run();
  fs.watch('src', { recursive: true }, () => { clearTimeout(globalThis.__t); globalThis.__t = setTimeout(run, 150); });
} else {
  await buildOnce();
}
