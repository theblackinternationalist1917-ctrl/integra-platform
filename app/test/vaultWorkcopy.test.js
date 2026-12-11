'use strict';
/* Plan 06 §5.4: the assistant's shell gets a plain working copy of a sealed vault, only inside one of the engine's
   own session workspaces, never with hidden paths, and never over a file already there. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');
const { workcopy } = require('../src/main/vaultWorkcopy');

async function sealedVault(t) {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'wc-vault-')), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  await backend.write('Plans/Venue.md', 'Venue: hall A\n');
  await backend.write('Plans/Budget.md', 'Budget\n');
  await backend.write('Index.md', 'Start\n');
  await backend.write('.integra/secret.md', 'hidden\n');
  const vault = new Vault();
  await vault.openSealed(backend, root);
  t.after(() => vault.close());
  return vault;
}
const session = async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-session-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'vault');
};

test('copies the named folder in the clear, inside the session workspace only', async (t) => {
  const vault = await sealedVault(t);
  const dest = await session(t);
  const out = await workcopy(vault, { paths: ['Plans'], dest });
  assert.deepEqual(out.copied.map((c) => c.path), ['Plans/Budget.md', 'Plans/Venue.md']);
  assert.equal(await fs.readFile(path.join(dest, 'Plans/Venue.md'), 'utf8'), 'Venue: hall A\n');
  await assert.rejects(fs.stat(path.join(dest, 'Index.md')));
});

test('the whole vault leaves hidden paths out', async (t) => {
  const vault = await sealedVault(t);
  const dest = await session(t);
  const out = await workcopy(vault, { paths: [''], dest });
  assert.ok(!out.copied.some((c) => c.path.startsWith('.')));
  assert.equal(out.copied.length, 3);
});

test('refuses destinations outside an engine session workspace, and plain vaults', async (t) => {
  const vault = await sealedVault(t);
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'elsewhere-'));
  t.after(() => fs.rm(other, { recursive: true, force: true }));
  await assert.rejects(workcopy(vault, { paths: [''], dest: path.join(other, 'vault') }), /refused/);
  await assert.rejects(workcopy(vault, { paths: [''], dest: 'relative/vault' }), /absolute/);
  const dest = await session(t);
  await assert.rejects(workcopy(vault, { paths: [''], dest: path.join(path.dirname(dest), 'other') }), /refused/);
  await assert.rejects(workcopy({ sealed: null }, { paths: [''], dest }), /plain folder/);
});

test('never overwrites a file already in the copy', async (t) => {
  const vault = await sealedVault(t);
  const dest = await session(t);
  await fs.mkdir(dest);
  await fs.writeFile(path.join(dest, 'Index.md'), 'mine');
  await assert.rejects(workcopy(vault, { paths: ['Index.md'], dest }), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(dest, 'Index.md'), 'utf8'), 'mine');
});
