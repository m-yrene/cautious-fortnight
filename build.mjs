// Bundles src/ into self-contained HTML files: party-line.html and party-line-win2000.html
import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const dev = process.argv.includes('--dev');

// Two editions from one game: the standard page, and a generated Windows 2000 edition whose
// shell (desktop, window chrome, menus, taskbar) and stylesheet are added by src/win2000/.
const EDITIONS = [
  { entry: 'src/main.js', tpl: 'src/index.html', css: ['src/ui/style.css'], out: 'party-line.html' },
  { entry: 'src/win2000/entry.js', tpl: 'src/win2000/index.html', css: ['src/ui/style.css', 'src/win2000/win2000.css'], out: 'party-line-win2000.html' },
];

async function buildOnce() {
  for (const ed of EDITIONS) await buildEdition(ed);
}

async function buildEdition(ed) {
  const t0 = Date.now();
  const js = await esbuild.build({
    entryPoints: [ed.entry],
    bundle: true,
    format: 'iife',
    minify: !dev,
    sourcemap: dev ? 'inline' : false,
    target: ['es2020'],
    write: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const css = ed.css.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  const tpl = fs.readFileSync(ed.tpl, 'utf8');
  const code = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = tpl
    .replace('/*__CSS__*/', () => css)
    .replace('/*__JS__*/', () => code);
  fs.writeFileSync(ed.out, html);
  console.log(`built ${ed.out} (${(html.length / 1024).toFixed(0)} KB) in ${Date.now() - t0} ms`);
}

if (watch) {
  const run = () => buildOnce().catch(e => console.error(e.message));
  await run();
  fs.watch('src', { recursive: true }, () => { clearTimeout(globalThis.__t); globalThis.__t = setTimeout(run, 150); });
} else {
  await buildOnce();
}
