'use strict';
/* Plan 06 §5.6: plain files leave a sealed vault only through Export a copy… and a watched, wiped temporary copy. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');
const { exportCopy, OpenCopies } = require('../src/main/plainExit');

async function until(check) {
  for (let i = 0; i < 200; i += 1) { if (await check().catch(() => false)) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail('timed out');
}
const tmp = (n) => fs.mkdtemp(path.join(os.tmpdir(), n));
async function sealed(t) {
  const root = path.join(await tmp('px-v-'), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  t.after(() => vault.close());
  await vault.writeBytes('Docs/a.txt', Buffer.from('alpha'));
  await vault.writeBytes('Docs/Sub/b.txt', Buffer.from('beta'));
  return vault;
}

test('export a copy writes plain bytes where chosen, a folder as a new folder', async (t) => {
  const vault = await sealed(t);
  const out = await tmp('px-out-');
  const file = path.join(out, 'saved.txt');
  const dialog = { showSaveDialog: async () => ({ filePath: file }), showOpenDialog: async () => ({ filePaths: [out] }) };
  assert.equal(await exportCopy({ vault, dialog, rel: 'Docs/a.txt' }), file);
  assert.equal(await fs.readFile(file, 'utf8'), 'alpha');
  const folder = await exportCopy({ vault, dialog, rel: 'Docs' });
  assert.equal(folder, path.join(out, 'Docs'));
  assert.equal(await fs.readFile(path.join(folder, 'Sub', 'b.txt'), 'utf8'), 'beta');
  assert.equal(await exportCopy({ vault, dialog, rel: 'Docs' }), path.join(out, 'Docs 2'));   // never merges into an existing folder
  assert.equal(await exportCopy({ vault, dialog: { showSaveDialog: async () => ({ canceled: true }) }, rel: 'Docs/a.txt' }), null);
});

test('a temporary copy opens, offers its changes back, keeps both when the vault moved on, and is wiped', async (t) => {
  const vault = await sealed(t);
  const dir = path.join(await tmp('px-cache-'), 'open');
  let changed, opened, closed = false;
  const answers = [1, 1];
  const dialog = { showMessageBox: async () => ({ response: answers.shift() }) };
  const copies = new OpenCopies({ dir, dialog, getWindow: () => null, settleMs: 5,
    confirm: async (f) => f, open: async (f) => { opened = f; },
    watch: (file, cb) => { changed = cb; return { close() { closed = true; } }; } });
  await copies.openCopy(vault, 'Docs/a.txt');
  assert.equal(await fs.readFile(opened, 'utf8'), 'alpha');
  assert.ok(opened.startsWith(dir));

  await fs.writeFile(opened, 'alpha edited');
  changed();
  await until(async () => (await vault.readBytes('Docs/a.txt')).toString() === 'alpha edited');

  // The vault's file changes while the other app holds its copy: both are kept.
  await vault.writeBytes('Docs/a.txt', Buffer.from('changed in vault'));
  await fs.writeFile(opened, 'alpha edited again');
  changed();
  await until(async () => (await vault.readBytes('Docs/a (edited copy).txt')).toString() === 'alpha edited again');
  assert.equal((await vault.readBytes('Docs/a.txt')).toString(), 'changed in vault');

  await copies.closeAll();
  assert.ok(closed);
  assert.deepEqual(await fs.readdir(dir), []);
  await fs.mkdir(path.join(dir, 'left-by-a-crash'), { recursive: true });
  await copies.sweep();
  await assert.rejects(fs.access(dir));
});

test('a copy that is not approved is wiped and nothing is opened', async (t) => {
  const vault = await sealed(t);
  const dir = path.join(await tmp('px-cache-'), 'open');
  const copies = new OpenCopies({ dir, dialog: {}, getWindow: () => null, confirm: async () => { throw new Error('cancelled'); }, open: async () => assert.fail('opened'), watch: () => assert.fail('watched') });
  await assert.rejects(copies.openCopy(vault, 'Docs/a.txt'), /cancelled/);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('a dragged-out file is a plain copy that is wiped on quit and with a failed read', async (t) => {
  const vault = await sealed(t);
  const dir = path.join(await tmp('px-cache-'), 'open');
  const copies = new OpenCopies({ dir, dialog: {}, getWindow: () => null, confirm: async () => '', open: async () => {} });
  const file = await copies.stageDrag(vault, 'Docs/a.txt');
  assert.equal(path.basename(file), 'a.txt');
  assert.equal(await fs.readFile(file, 'utf8'), 'alpha');
  await assert.rejects(copies.stageDrag(vault, 'Docs/missing.txt'));
  assert.equal((await fs.readdir(dir)).length, 1);
  await copies.closeAll();
  assert.deepEqual(await fs.readdir(dir), []);
});
