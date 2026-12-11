'use strict';
/* Plan 06 stage 2: the document readers' file operations (documentFiles.js) behave the same on a plain
   folder and on a sealed vault, and a sealed vault's kept originals never rest on disk in the clear. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { registerDocumentFiles } = require('../src/main/documentFiles');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

const pdf = (text) => new Uint8Array(Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`));
const tmp = (name) => fs.mkdtemp(path.join(os.tmpdir(), name));

async function plain() {
  const root = await tmp('docs-plain-');
  const vault = new Vault();
  await vault.open(root);
  return { vault, root };
}
async function sealed() {
  const root = path.join(await tmp('docs-sealed-'), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  return { vault, root };
}

for (const [mode, make] of Object.entries({ plain, sealed })) {
  test(`${mode}: write over the version read, keep the original once, revert, create beside`, async (t) => {
    const { vault, root } = await make();
    t.after(() => vault.close());
    const userData = await tmp('docs-app-');
    await vault.mkdirp('Library');
    await vault.writeBytes('Library/Paper.pdf', Buffer.from(pdf('original')));
    const handlers = new Map();
    registerDocumentFiles({ ipcMain: { handle: (n, fn) => handlers.set(n, fn) }, vault, userData, kind: 'pdf' });
    const call = (name, ...args) => handlers.get(`pdfFile:${name}`)({}, ...args);

    const first = await call('read', 'Library/Paper.pdf');
    assert.match(Buffer.from(first.bytes).toString(), /original/);
    assert.equal(await call('original', 'Library/Paper.pdf'), null);

    const one = await call('write', 'Library/Paper.pdf', pdf('marked once'), { mtimeMs: first.mtimeMs, size: first.size });
    assert.equal(one.ok, true);
    assert.match(Buffer.from((await call('read', 'Library/Paper.pdf')).bytes).toString(), /marked once/);
    assert.ok((await call('original', 'Library/Paper.pdf')).keptAt);

    assert.deepEqual(await call('write', 'Library/Paper.pdf', pdf('stale'), { mtimeMs: first.mtimeMs, size: first.size }), { ok: false, conflict: true });
    await call('write', 'Library/Paper.pdf', pdf('marked twice'), { mtimeMs: one.mtimeMs, size: one.size });

    await call('revert', 'Library/Paper.pdf');
    assert.match(Buffer.from((await call('read', 'Library/Paper.pdf')).bytes).toString(), /original/);
    assert.equal(await call('original', 'Library/Paper.pdf'), null);

    const made = await call('create', 'Library/Paper.pdf', pdf('pages'), 'Paper pages.pdf');
    assert.equal(made, 'Library/Paper pages.pdf');
    assert.equal(await call('create', 'Library/Paper.pdf', pdf('again'), 'Paper pages.pdf'), 'Library/Paper pages 2.pdf');

    await assert.rejects(call('write', 'Library/Missing.pdf', pdf('x'), { mtimeMs: 1, size: 1 }));
    await assert.rejects(call('read', 'Note.md'), /Not a PDF/);
    await assert.rejects(call('read', '../outside.pdf'), /escapes the vault|Invalid/);

    if (mode === 'sealed') {
      // Nothing readable reaches disk: not in the vault folder, not among the kept originals.
      const walk = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).flatMap((e) => e.isDirectory() ? [] : [path.join(dir, e.name)]);
      const dirs = [root, path.join(root, 'objects')];
      for (const shard of await fs.readdir(path.join(root, 'objects'))) dirs.push(path.join(root, 'objects', shard));
      const keptDirs = [];
      const deep = async (dir) => { for (const e of await fs.readdir(dir, { withFileTypes: true })) if (e.isDirectory()) { keptDirs.push(path.join(dir, e.name)); await deep(path.join(dir, e.name)); } };
      await deep(userData);
      for (const dir of [...dirs, ...keptDirs]) for (const file of await walk(dir)) assert.ok(!(await fs.readFile(file)).includes('%PDF-'), file);
    }
  });
}
