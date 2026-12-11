/*
 * The Word reader's file layer: the parts of a .docx in and out (docxZip.js) — every part comes
 * back as it was, in its order — and the same guarded writes as the PDF reader (documentFiles.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import JSZipShim, { Parts } from '../src/renderer/js/docxZip.js';

const require = createRequire(import.meta.url);
const { Vault } = require('../src/main/vault.js');
const { registerDocumentFiles } = require('../src/main/documentFiles.js');

const docx = (body = 'one') => zipSync({
  '[Content_Types].xml': strToU8('<Types/>'),
  'word/document.xml': strToU8(`<w:document><w:body>${body}</w:body></w:document>`),
  'word/media/a.png': new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
});

test('parts come out as they went in, with only the changed one changed', async () => {
  const parts = new Parts(docx());
  assert.equal(parts.text('word/document.xml'), '<w:document><w:body>one</w:body></w:document>');
  parts.set('word/document.xml', '<w:document><w:body>two</w:body></w:document>');
  const out = unzipSync(parts.zip());
  assert.deepEqual(Object.keys(out), ['[Content_Types].xml', 'word/document.xml', 'word/media/a.png']);
  assert.equal(strFromU8(out['word/document.xml']), '<w:document><w:body>two</w:body></w:document>');
  assert.deepEqual([...out['word/media/a.png']], [137, 80, 78, 71, 1, 2, 3]);
  // docx-preview's view: a swapped part, the rest shared, and the original left alone.
  const view = parts.withParts({ 'word/document.xml': 'tagged' });
  const zip = await JSZipShim.loadAsync(view);
  assert.equal(await zip.files['word/document.xml'].async('string'), 'tagged');
  assert.equal(parts.text('word/document.xml'), '<w:document><w:body>two</w:body></w:document>');
  assert.equal((await zip.files['word/media/a.png'].async('blob')).type, 'image/png');
});

test('a zip without a Word document is refused', () => {
  assert.throws(() => new Parts(zipSync({ 'a.txt': strToU8('x') })), /not a Word document/);
  assert.throws(() => new Parts(new Uint8Array([1, 2, 3])));
});

test('Word documents are written over the version read only, kept, reverted, and never written as anything else', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-docx-'));
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-docx-app-'));
  await fs.writeFile(path.join(root, 'Paper.docx'), docx('original'));
  await fs.writeFile(path.join(root, 'Note.md'), '# Note\n');
  const vault = new Vault();
  await vault.open(root);
  t.after(() => vault.close());
  const handlers = new Map();
  registerDocumentFiles({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, userData, kind: 'docx' });
  const call = (name, ...args) => handlers.get(`docxFile:${name}`)({}, ...args);

  const first = await call('read', 'Paper.docx');
  const one = await call('write', 'Paper.docx', docx('edited'), { mtimeMs: first.mtimeMs, size: first.size });
  assert.equal(one.ok, true);
  assert.deepEqual(await call('write', 'Paper.docx', docx('stale'), { mtimeMs: first.mtimeMs, size: first.size }), { ok: false, conflict: true });
  await assert.rejects(call('write', 'Paper.docx', strToU8('%PDF-1.7'), { mtimeMs: one.mtimeMs, size: one.size }), /Not a Word document/);
  const { mtimeMs, size } = await fs.stat(path.join(root, 'Note.md'));
  await assert.rejects(call('write', 'Note.md', docx(), { mtimeMs, size }), /Not a Word document/);
  assert.match(await call('create', 'Paper.docx', docx('mine'), 'Paper (conflicted copy).docx'), /^Paper \(conflicted copy\)\.docx$/);
  await call('revert', 'Paper.docx');
  assert.match(strFromU8(unzipSync(new Uint8Array(await fs.readFile(path.join(root, 'Paper.docx'))))['word/document.xml']), /original/);
  assert.ok((await fs.readdir(path.join(userData, 'docx-originals'))).length, 'kept apart from PDF originals');
});
