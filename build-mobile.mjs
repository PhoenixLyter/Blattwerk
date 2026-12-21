// Baut die Web-Schicht der Mobilfassung nach mobile/www (danach: cd mobile && npx cap sync)
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
const out = 'mobile/www/';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ['mobile/src/main.js'], bundle: true, format: 'esm', platform: 'browser', target: ['chrome100', 'safari15'],
  alias: { 'pdfjs-dist': './node_modules/pdfjs-dist/legacy/build/pdf.mjs' },   // ältere WebViews: Legacy-Build von PDF.js
  outfile: out + 'app.js', minify: true, legalComments: 'none', logLevel: 'warning',
});
const p = 'node_modules/pdfjs-dist/';
cpSync(p + 'legacy/build/pdf.worker.min.mjs', out + 'pdf.worker.min.js');     // Endung .js: wird überall als JavaScript ausgeliefert
cpSync(p + 'legacy/web/pdf_viewer.css', out + 'pdf_viewer.css');
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(p + d, out + d, { recursive: true });
cpSync(p + 'legacy/web/images', out + 'images', { recursive: true });
cpSync('src/style.css', out + 'style.css');
cpSync('mobile/src/mobile.css', out + 'mobile.css');
cpSync('mobile/src/index.html', out + 'index.html');
console.log('mobile bundle ok');
