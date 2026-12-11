'use strict';
/* Plan 06 §5.9: export a sealed vault as a package and bring it back, as a new vault or into a folder, without
   overwriting anything and without leaving half an import behind. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');
const { exportVault, importInto, openAsNewVault } = require('../src/main/vaultPackages');

const tmp = async (t, name) => { const d = await fs.mkdtemp(path.join(os.tmpdir(), name)); t.after(() => fs.rm(d, { recursive: true, force: true })); return d; };
const keysFor = () => { const k = { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) }; return { createVault: (dir) => SealedBackend.create(dir, k) }; };

async function sourceVault(t) {
  const root = path.join(await tmp(t, 'src-'), 'Mine');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  await backend.write('Plans/Venue.md', 'Venue: hall A');
  await backend.write('Index.md', 'Start');
  await backend.write('.integra/state.md', 'hidden');
  const vault = new Vault(); await vault.openSealed(backend, root);
  t.after(() => vault.close());
  return vault;
}

test('exports a sealed vault and opens it as a new vault elsewhere', async (t) => {
  const vault = await sourceVault(t);
  const out = await tmp(t, 'out-');
  const file = path.join(out, 'Mine.integravault');
  const done = await exportVault({ vault, file, secret: { passphrase: 'pass words' } });
  assert.equal(done.files, 2, 'hidden paths are left out');
  const dir = path.join(out, 'Copy');
  const { backend, files } = await openAsNewVault({ keys: keysFor(), file, secret: { passphrase: 'pass words' }, dir });
  t.after(() => backend.close());
  assert.equal(files, 2);
  assert.equal((await backend.read('Plans/Venue.md')).toString(), 'Venue: hall A');
});

test('importing into an existing vault never overwrites', async (t) => {
  const vault = await sourceVault(t);
  const out = await tmp(t, 'out-');
  const file = path.join(out, 'p.integravault');
  await exportVault({ vault, file, secret: null });
  const r = await importInto({ backend: vault.sealed, file });
  assert.equal(r.files, 2);
  assert.equal((await vault.sealed.read('Index.md')).toString(), 'Start');
  assert.ok(r.renamed.some((x) => x.to === 'Index (2).md'));
});

test('a refused or failed import leaves nothing behind, and never deletes a folder it did not make', async (t) => {
  const vault = await sourceVault(t);
  const out = await tmp(t, 'out-');
  const file = path.join(out, 'p.integravault');
  await exportVault({ vault, file, secret: { passphrase: 'x' } });
  const before = vault.sealed.list().length;
  await assert.rejects(importInto({ backend: vault.sealed, file, secret: { passphrase: 'x' }, folder: 'Imported', onManifest: () => { throw new Error('cancelled'); } }), /cancelled/);
  assert.equal(vault.sealed.list().length, before);
  const busy = path.join(out, 'Busy'); await fs.mkdir(busy); await fs.writeFile(path.join(busy, 'mine.txt'), 'keep');
  await assert.rejects(openAsNewVault({ keys: keysFor(), file, secret: { passphrase: 'x' }, dir: busy }), /empty folder/);
  assert.equal(await fs.readFile(path.join(busy, 'mine.txt'), 'utf8'), 'keep');
  const fresh = path.join(out, 'Fresh');
  await assert.rejects(openAsNewVault({ keys: keysFor(), file, secret: { passphrase: 'wrong' }, dir: fresh }));
  await assert.rejects(fs.stat(fresh));
});
