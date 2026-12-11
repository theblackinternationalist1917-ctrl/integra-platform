'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerSharedVaultCreation } = require('../src/main/sharedVaultCreation');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-create-shared-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const h = { dir, calls: [], copies: [], vault: { root: '/old', generation: 1, isOpen: true }, result: { filePath: path.join(dir, 'Team') } };
  h.dialog = { showSaveDialog: async () => h.result };
  h.service = { permission: () => ({ allowed: true, shared: false }), createShared: async options => { h.calls.push(options); return { invite: 'private-invite' }; } };
  registerSharedVaultCreation({ ipcMain: { handle: (_channel, fn) => { h.create = alias => fn(null, alias); } },
    dialog: h.dialog, clipboard: { writeText: text => h.copies.push(text) }, documents: dir, getWindow: () => ({}),
    vault: h.vault, service: h.service, open: async (root, recheck) => { recheck(); h.vault.root = root; h.vault.generation++; return root; } });
  return h;
}
test('creates and opens a new shared folder with a cleaned alias and copies the invite privately', async t => {
  const h = await fixture(t), root = await h.create('  Alice  ');
  assert.equal(root, h.result.filePath); assert.ok((await fs.stat(root)).isDirectory());
  assert.deepEqual(h.calls, [{ root, name: 'Team', alias: 'Alice' }]);
  assert.deepEqual(h.copies, ['private-invite']); assert.equal(root.includes('private-invite'), false);
});
test('cancellation and an empty alias create nothing', async t => {
  const h = await fixture(t); await assert.rejects(h.create(' '), /Choose a name/);
  h.result = { canceled: true }; assert.equal(await h.create('Alice'), null);
  assert.deepEqual(await fs.readdir(h.dir), []); assert.equal(h.calls.length, 0);
});
test('never adopts or overwrites an existing folder', async t => {
  const h = await fixture(t); await fs.mkdir(h.result.filePath);
  await fs.writeFile(path.join(h.result.filePath, 'keep.md'), 'existing');
  await assert.rejects(h.create('Alice'), /already exists/);
  assert.equal(await fs.readFile(path.join(h.result.filePath, 'keep.md'), 'utf8'), 'existing');
  assert.equal(h.calls.length, 0);
});
test('a vault switch during the picker or a protected destination prevents creation', async t => {
  const h = await fixture(t);
  h.dialog.showSaveDialog = async () => { h.vault.generation++; return h.result; };
  await assert.rejects(h.create('Alice'), /Vault changed/);
  h.dialog.showSaveDialog = async () => h.result;
  h.service.permission = () => ({ allowed: false, shared: true, reason: 'The shared vault is locked' });
  await assert.rejects(h.create('Alice'), /locked/);
  assert.deepEqual(await fs.readdir(h.dir), []); assert.equal(h.calls.length, 0);
});
test('a failed share preserves the new folder and any concurrently written data', async t => {
  const h = await fixture(t);
  h.service.createShared = async ({ root }) => { await fs.writeFile(path.join(root, 'keep.md'), 'new data'); throw new Error('Storage unavailable'); };
  await assert.rejects(h.create('Alice'), /new folder remains/);
  assert.equal(await fs.readFile(path.join(h.result.filePath, 'keep.md'), 'utf8'), 'new data');
  assert.equal(h.vault.root, '/old'); assert.deepEqual(h.copies, []);
});
