#!/usr/bin/env node
'use strict';
/*
 * PDF.js, copied into src/renderer/vendor/pdfjs/ from the npm package of one pinned version.
 *
 *   node scripts/vendor-pdfjs.js            -> npm pack pdfjs-dist@VERSION, then copy
 *   node scripts/vendor-pdfjs.js <dir>      -> copy from an unpacked package at <dir>
 *
 * What is copied: the library and its worker; the viewer component the PDF reader is built on
 * (pages, text layer, links, find, the annotation editors); the decoders for scanned pages
 * (JBIG2, CCITT and JPEG 2000 run as WebAssembly); the standard fonts, for PDFs that name
 * Helvetica or Times without embedding them; the character maps CJK text needs; and the
 * viewer's icons.
 *
 * The viewer's stylesheet is rewritten on the way in. As shipped, it styles `:root` and
 * generic class names (`.hidden`, `.selected`, `.highlight`, `.dialog`), and some of its rules
 * reach every element on the page; loaded as it is it would restyle the whole app. Wrapped
 * in `@scope (.pdf-reader)`, with `:root` read as the reader itself, it applies inside the
 * reader and nowhere else.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = '5.7.284';
const DEST = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'pdfjs');

function unpacked() {
  if (process.argv[2]) return path.resolve(process.argv[2]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-'));
  execFileSync('npm', ['pack', `pdfjs-dist@${VERSION}`], { cwd: tmp, stdio: 'ignore' });
  execFileSync('tar', ['xzf', `pdfjs-dist-${VERSION}.tgz`], { cwd: tmp });
  return path.join(tmp, 'package');
}

const src = unpacked();
const version = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
if (version !== VERSION) throw new Error(`expected pdfjs-dist ${VERSION}, found ${version}`);

const copy = (from, to = from) => {
  fs.mkdirSync(path.dirname(path.join(DEST, to)), { recursive: true });
  fs.copyFileSync(path.join(src, from), path.join(DEST, to));
};
const copyDir = (from, to, keep = () => true) => {
  fs.rmSync(path.join(DEST, to), { recursive: true, force: true });
  for (const name of fs.readdirSync(path.join(src, from))) if (keep(name)) copy(`${from}/${name}`, `${to}/${name}`);
};

copy('build/pdf.min.mjs', 'pdf.min.mjs');
copy('build/pdf.worker.min.mjs', 'pdf.worker.min.mjs');
copy('web/pdf_viewer.mjs', 'pdf_viewer.mjs');
copy('LICENSE', 'LICENSE');
// The decoders, not the JavaScript sandbox (quickjs): PDF scripts are never run.
copyDir('wasm', 'wasm', (name) => !name.startsWith('quickjs'));
copyDir('standard_fonts', 'standard_fonts');
copyDir('cmaps', 'cmaps');

// --- the stylesheet, scoped -----------------------------------------------------------------
const css = fs.readFileSync(path.join(src, 'web/pdf_viewer.css'), 'utf8');
const icons = new Set([...css.matchAll(/url\((?:"|')?images\/([\w.-]+)/g)].map((m) => m[1]));
copyDir('web/images', 'images', (name) => icons.has(name));
const scoped = css.replace(/:root\b/g, ':scope');
// Two of its variables PDF.js reads in script from the document root, not from the page they
// style (a text box's padding, an editor's outline); without them a new text box is placed at
// NaN and lands in the page's corner. Those two stay on :root, as published.
const rootVars = ['--outline-width', '--freetext-padding'].map((name) => {
  const m = new RegExp(`${name}:([^;]+);`).exec(css);
  if (!m) throw new Error(`pdf_viewer.css no longer defines ${name}; check what PDF.js reads from the root`);
  return `  ${name}:${m[1]};`;
});
fs.writeFileSync(path.join(DEST, 'pdf_viewer.css'),
  `/* PDF.js ${VERSION} web/pdf_viewer.css, scoped to the reader by scripts/vendor-pdfjs.js. */\n`
  + `:root {\n${rootVars.join('\n')}\n}\n`
  + `@scope (.pdf-reader) {\n${scoped}\n}\n`);

console.log(`PDF.js ${VERSION} vendored into ${path.relative(process.cwd(), DEST)}`);
