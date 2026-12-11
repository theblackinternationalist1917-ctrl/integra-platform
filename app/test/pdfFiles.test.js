'use strict';
/* The PDF reader's file operations: writes only over the version read, the original kept and
   restored, new PDFs never overwrite, and only PDF.js's own data files are served. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { registerPdfFiles } = require('../src/main/pdfFiles');

const pdf = (text) => new Uint8Array(Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`));

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-pdf-'));
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-pdf-app-'));
  await fs.mkdir(path.join(root, 'Library'));
  await fs.writeFile(path.join(root, 'Library', 'Paper.pdf'), pdf('original'));
  await fs.writeFile(path.join(root, 'Note.md'), '# Note\n');
  const vault = new Vault();
  await vault.open(root);
  t.after(() => vault.close());
  const handlers = new Map();
  registerPdfFiles({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, userData });
  const call = (name, ...args) => handlers.get(`pdfFile:${name}`)({}, ...args);
  return { root, userData, call };
}

test('a write lands only over the version it was made from, and keeps the original once', async (t) => {
  const { root, call } = await fixture(t);
  const file = path.join(root, 'Library', 'Paper.pdf');
  const first = await call('read', 'Library/Paper.pdf');
  assert.equal(Buffer.from(first.bytes).toString(), Buffer.from(pdf('original')).toString());
  assert.equal(await call('original', 'Library/Paper.pdf'), null);

  const one = await call('write', 'Library/Paper.pdf', pdf('marked once'), { mtimeMs: first.mtimeMs, size: first.size });
  assert.equal(one.ok, true);
  assert.match(await fs.readFile(file, 'utf8'), /marked once/);
  assert.ok((await call('original', 'Library/Paper.pdf')).keptAt);

  // The stale version is refused, and nothing is written.
  const stale = await call('write', 'Library/Paper.pdf', pdf('stale'), { mtimeMs: first.mtimeMs, size: first.size });
  assert.deepEqual(stale, { ok: false, conflict: true });
  assert.match(await fs.readFile(file, 'utf8'), /marked once/);

  await call('write', 'Library/Paper.pdf', pdf('marked twice'), { mtimeMs: one.mtimeMs, size: one.size });
  // Revert brings back the file as it was before the first change, not the one before last.
  await call('revert', 'Library/Paper.pdf');
  assert.match(await fs.readFile(file, 'utf8'), /original/);
  assert.equal(await call('original', 'Library/Paper.pdf'), null);
  // No temporary files are left beside it.
  assert.deepEqual(await fs.readdir(path.join(root, 'Library')), ['Paper.pdf']);
});

test('only PDFs, inside the vault, holding PDF bytes', async (t) => {
  const { root, call } = await fixture(t);
  const { mtimeMs, size } = await fs.stat(path.join(root, 'Note.md'));
  await assert.rejects(call('write', 'Note.md', pdf('x'), { mtimeMs, size }), /Not a PDF/);
  await assert.rejects(call('read', '../outside.pdf'), /escapes the vault/);
  const paper = await call('read', 'Library/Paper.pdf');
  await assert.rejects(call('write', 'Library/Paper.pdf', new Uint8Array(Buffer.from('<html>')), paper), /Not a PDF/);
  await assert.rejects(call('write', 'Library/Paper.pdf', 'text', paper), /Invalid PDF/);
});

test('a new PDF takes a free name beside the original and never overwrites', async (t) => {
  const { root, call } = await fixture(t);
  assert.equal(await call('create', 'Library/Paper.pdf', pdf('pages'), 'Paper (pages 1–2).pdf'), 'Library/Paper (pages 1–2).pdf');
  assert.equal(await call('create', 'Library/Paper.pdf', pdf('again'), 'Paper (pages 1–2).pdf'), 'Library/Paper (pages 1–2) 2.pdf');
  // A name cannot carry a path.
  assert.equal(await call('create', 'Library/Paper.pdf', pdf('x'), '../../Escape.pdf'), 'Library/.. Escape.pdf');
  await assert.rejects(call('create', 'Library/Paper.pdf', pdf('x'), 'Script.sh'), /Invalid name/);
  assert.match(await fs.readFile(path.join(root, 'Library', 'Paper (pages 1–2).pdf'), 'utf8'), /pages/);
});

test('PDF.js data files come from the vendored folder only', async (t) => {
  const { call } = await fixture(t);
  const font = await call('asset', 'standardFontDataUrl', 'FoxitSerif.pfb');
  assert.ok(font.byteLength > 1000);
  assert.ok((await call('asset', 'wasmUrl', 'jbig2.wasm')).byteLength > 1000);
  await assert.rejects(call('asset', 'standardFontDataUrl', '../pdf.min.mjs'), /Unknown PDF asset/);
  await assert.rejects(call('asset', 'other', 'FoxitSerif.pfb'), /Unknown PDF asset/);
  await assert.rejects(call('asset', 'wasmUrl', '.hidden'), /Unknown PDF asset/);
});
