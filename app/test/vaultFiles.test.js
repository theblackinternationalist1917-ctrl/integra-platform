'use strict';
/* The explorer's file operations: nothing overwrites, names are made free the Finder way. */
const { test: base } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const files = require('../src/main/vaultFiles');

const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

async function plainFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-files-'));
  await fs.writeFile(path.join(root, 'Note.md'), '# Note\n');
  await fs.mkdir(path.join(root, 'Archive'));
  await fs.writeFile(path.join(root, 'Archive', 'Note.md'), '# Other\n');
  const vault = new Vault();
  await vault.open(root);
  // Closed however the test ends: an open vault keeps its file watcher, and the run with it.
  t.after(() => vault.close());
  return { root, vault };
}

async function sealedFixture(t) {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-files-sealed-')), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  await vault.create('Note.md', '# Note\n');
  await vault.create('Archive/Note.md', '# Other\n');
  t.after(() => vault.close());
  return { root, vault };
}

const write = (vault, rel, text) => (vault.sealed ? vault.create(rel, text) : fs.writeFile(vault.resolve(rel), text));

for (const [mode, fixture] of Object.entries({ plain: plainFixture, sealed: sealedFixture })) {
  const test = (name, fn) => base(`${mode}: ${name}`, fn);

  test('new folders and duplicates take the next free name', async (t) => {
    const { vault } = await fixture(t);
    assert.equal(await files.mkdir(vault, '', 'New folder'), 'New folder');
    assert.equal(await files.mkdir(vault, '', 'New folder'), 'New folder 2');
    assert.equal(await files.duplicate(vault, 'Note.md'), 'Note copy.md');
    assert.equal(await files.duplicate(vault, 'Note.md'), 'Note copy 2.md');
  });

  test('moves refuse to overwrite, and a folder never goes inside itself', async (t) => {
    const { vault } = await fixture(t);
    await assert.rejects(files.move(vault, ['Note.md'], 'Archive'), /already exists/);
    await files.mkdir(vault, '', 'Box');
    assert.deepEqual(await files.move(vault, ['Box'], 'Box'), []);
    assert.deepEqual(await files.move(vault, ['Archive'], 'Box'), [{ from: 'Archive', to: 'Box/Archive' }]);
  });

  test('rename refuses a taken name but allows a change of case', async (t) => {
    const { vault } = await fixture(t);
    await write(vault, 'Two.md', 'x');
    await assert.rejects(vault.rename('Two.md', 'Note.md'), /already exists/);
    await vault.rename('Two.md', 'two.md');
  });

}

base('plain: explorer file operations refuse paths through outside symlinks', async t => {
  const { root, vault } = await plainFixture(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-files-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.symlink(outside, path.join(root, 'linked-dir'));
  await fs.symlink(path.join(outside, 'outside.md'), path.join(root, 'linked.md'));
  await assert.rejects(files.mkdir(vault, 'linked-dir', 'new'), /escapes the vault/);
  await assert.rejects(files.duplicate(vault, 'linked.md'), /escapes the vault/);
  await assert.rejects(files.importFiles(vault, [path.join(root, 'Note.md')], 'linked-dir'), /escapes the vault/);
  assert.deepEqual(await fs.readdir(outside), []);
});
