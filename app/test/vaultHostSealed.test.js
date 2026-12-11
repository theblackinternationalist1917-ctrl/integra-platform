'use strict';
/* Plan 06 §5.4: the assistant's host calls give the same answers on a sealed vault as on a plain one. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { VaultHost, hash } = require('../src/main/vaultHost');
const { Vault } = require('../src/main/vault');
const { VaultIndex } = require('../src/main/vaultIndex');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

async function sealedHost(t) {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'host-sealed-')), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault(); await vault.openSealed(backend, root);
  await vault.create('note.md', 'Original');
  await vault.create('Sub/other.md', '# Other\nThe Kollontai line\nsecond [[note]]');
  const index = new VaultIndex(vault);
  t.after(() => vault.close());
  return new VaultHost(vault, index);
}
const edit = async (host, p, text, exists = true) => {
  const cur = await host.read(p, true);
  return { path: p, old_hash: cur.revision, exists, editor_revision: cur.editor_revision, new_text: text, new_hash: hash(text) };
};

test('read, edit, undo, create-then-undo and remove-then-restore work on a sealed vault', async (t) => {
  const host = await sealedHost(t);
  assert.equal((await host.read('note.md')).content, 'Original');
  assert.equal((await host.apply(await edit(host, 'note.md', 'Changed'))).ok, true);
  assert.equal((await host.vault.read('note.md')).content, 'Changed');
  await host.undoEdit('note.md');
  assert.equal((await host.read('note.md')).content, 'Original');

  assert.equal((await host.apply(await edit(host, 'made.md', 'New', false))).ok, true);
  await host.undoEdit('made.md');
  assert.equal(await host.vault.exists('made.md'), false);

  const gone = await host.apply({ ...(await edit(host, 'note.md', '')), remove: true });
  assert.equal(gone.deleted, true);
  assert.equal(await host.vault.exists('note.md'), false);
  assert.equal((await host.undoEdit('note.md')).restored, true);
  assert.equal((await host.read('note.md')).content, 'Original');
});

test('a changed note refuses acceptance; hidden, skill and outside paths are refused', async (t) => {
  const host = await sealedHost(t);
  const p = await edit(host, 'note.md', 'Mine');
  await host.vault.writeBytes('note.md', 'Elsewhere');
  assert.equal((await host.apply(p)).conflict, true);
  await assert.rejects(host.read('.secret.md', true), /visible markdown/);
  await assert.rejects(host.read('../x.md', true), /escapes|visible/);
  await assert.rejects(host.read('Integra/Skills/s.md', true), /disabled/);
});

test('list, grep and links over the index answer from sealed notes', async (t) => {
  const host = await sealedHost(t);
  const list = await host.handle('vault.list', { pattern: '*.md' });
  assert.deepEqual(list.notes.sort(), ['Sub/other.md', 'note.md']);
  const found = await host.handle('vault.grep', { text: 'kollontai' });
  assert.equal(found.total, 1);
  assert.equal(found.files[0].path, 'Sub/other.md');
  assert.equal(found.files[0].hits[0].line, 2);
  assert.equal(found.files[0].revision, hash('# Other\nThe Kollontai line\nsecond [[note]]'));
  const links = await host.handle('vault.links', { path: 'Sub/other.md' });
  assert.ok(JSON.stringify(links).includes('note'));
});

test('folder access (plan 03 §5.4): a note the person cannot read is not there for the assistant — read, list or grep', async (t) => {
  const host = await sealedHost(t);
  host.live = { readable: async (name) => !name.startsWith('Sub/') };
  assert.equal((await host.read('note.md')).content, 'Original');
  await assert.rejects(() => host.read('Sub/other.md'), /not available to this person/);
  await assert.rejects(() => host.safe('Sub/other.md'), /not available to this person/);
  host.live = null;
  assert.match((await host.read('Sub/other.md')).content, /Kollontai/);
});
