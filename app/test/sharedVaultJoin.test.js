'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerSharedVaultJoin } = require('../src/main/sharedVaultJoin');
const { encodeInvite, newSigningPair, newVaultKey } = require('../src/main/collab/keys');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-join-shared-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const invite = encodeInvite({ key: newVaultKey(), epoch: 0, adminPublicKey: newSigningPair().publicKey,
    ticket: { seed: Buffer.alloc(32), sig: Buffer.alloc(64) }, name: 'Reading group' });
  const h = { dir, invite, calls: [], dialogs: [], opens: [], handlers: {},
    vault: { root: '/old', generation: 1, isOpen: true }, result: { filePath: path.join(dir, 'Reading group') } };
  h.dialog = { showSaveDialog: async (_win, options) => { h.dialogs.push(options); return h.result; } };
  h.service = { permission: () => ({ allowed: true, shared: false }), join: async options => h.calls.push(options) };
  h.open = async (root, recheck) => { recheck(); h.opens.push(root); h.vault.root = root; h.vault.generation++; return root; };
  registerSharedVaultJoin({ ipcMain: { handle: (channel, fn) => { h.handlers[channel] = (...args) => fn(null, ...args); } },
    dialog: h.dialog, documents: dir, getWindow: () => ({}), vault: h.vault, service: h.service,
    open: (...args) => h.open(...args) });
  h.join = (link = invite, alias = '  Alice  ') => h.handlers['collab:join'](link, alias);
  return h;
}

test('preview exposes only the vault name; joining cleans the alias and opens the chosen new folder', async t => {
  const h = await fixture(t);
  assert.deepEqual(h.handlers['collab:inspectInvite'](h.invite), { name: 'Reading group' });
  const root = await h.join();
  assert.equal(root, h.result.filePath); assert.ok((await fs.stat(root)).isDirectory());
  assert.deepEqual(h.calls, [{ invite: h.invite, root, alias: 'Alice' }]);
  assert.deepEqual(h.opens, [root]); assert.equal(h.dialogs[0].defaultPath, root);
});
test('production network admission replaces the old folder picker without switching the solo vault', async t => {
  const h = await fixture(t), joins = [];
  h.service.networks = { join: async input => { joins.push(input); return 'a'.repeat(32); } };
  assert.deepEqual(await h.join(), { network: true, id: 'a'.repeat(32), name: 'Reading group' });
  assert.equal(h.dialogs.length, 0); assert.equal(h.opens.length, 0); assert.equal(h.vault.root, '/old');
  assert.deepEqual(joins, [{ invite: h.invite, alias: 'Alice' }]);
  assert.deepEqual(await h.join('integra-network:v1:' + h.invite), { network: true, id: 'a'.repeat(32), name: 'Reading group' });
});
test('invalid links and missing aliases fail before the picker; cancellation creates nothing', async t => {
  const h = await fixture(t);
  assert.match(h.handlers['collab:inspectInvite']('https://example.com').error, /not an Integra invite/);
  await assert.rejects(h.join('https://example.com'), /not an Integra invite/);
  await assert.rejects(h.join(h.invite, ' '), /Choose a name/);
  assert.equal(h.dialogs.length, 0);
  h.result = { canceled: true }; assert.equal(await h.join(), null);
  assert.deepEqual(await fs.readdir(h.dir), []); assert.deepEqual(h.calls, []); assert.deepEqual(h.opens, []);
});
test('existing folders are never adopted or overwritten', async t => {
  const h = await fixture(t); await fs.mkdir(h.result.filePath);
  await fs.writeFile(path.join(h.result.filePath, 'keep.md'), 'existing');
  await assert.rejects(h.join(), /already exists/);
  assert.equal(await fs.readFile(path.join(h.result.filePath, 'keep.md'), 'utf8'), 'existing');
  assert.deepEqual(h.calls, []); assert.deepEqual(h.opens, []);
});
test('a changed vault or a protected destination prevents joining', async t => {
  const h = await fixture(t);
  h.dialog.showSaveDialog = async () => { h.vault.generation++; return h.result; };
  await assert.rejects(h.join(), /Vault changed/);
  h.dialog.showSaveDialog = async () => h.result;
  h.service.permission = () => ({ allowed: false, shared: true, reason: 'The shared vault is locked' });
  await assert.rejects(h.join(), /locked/);
  assert.deepEqual(await fs.readdir(h.dir), []); assert.deepEqual(h.calls, []);
});
test('a join failure preserves any received data and leaves the current vault open', async t => {
  const h = await fixture(t);
  h.service.join = async ({ root }) => { await fs.writeFile(path.join(root, 'received.md'), 'new data'); throw new Error('Storage unavailable'); };
  await assert.rejects(h.join(), /new folder remains/);
  assert.equal(await fs.readFile(path.join(h.result.filePath, 'received.md'), 'utf8'), 'new data');
  assert.equal(h.vault.root, '/old'); assert.deepEqual(h.opens, []);
});
test('a vault change while joining preserves the new folder without switching to it', async t => {
  const h = await fixture(t);
  h.service.join = async () => { h.vault.generation++; };
  await assert.rejects(h.join(), /Vault changed.*new folder remains/);
  assert.ok((await fs.stat(h.result.filePath)).isDirectory()); assert.deepEqual(h.opens, []);
});
test('concurrent joins are refused and cancelling releases the guard for retry', async t => {
  const h = await fixture(t); let finish;
  h.dialog.showSaveDialog = () => new Promise(resolve => { finish = resolve; });
  const first = h.join();
  await assert.rejects(h.join(), /already being joined/);
  finish({ canceled: true }); assert.equal(await first, null);
  h.dialog.showSaveDialog = async () => h.result;
  assert.equal(await h.join(), h.result.filePath);
});
