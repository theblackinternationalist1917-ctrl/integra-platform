'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Vault } = require('../src/main/vault');
const { NetworkLibrary } = require('../src/main/networks/library');
const { writePackage } = require('../src/main/packages/container');
async function fixture(t, item, sealed = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'network-library-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'Personal'), vault = new Vault();
  if (sealed) { const { SealedBackend } = require('../src/main/sealed/sealedBackend'); const { random } = require('../src/main/sealed/crypto'); await vault.openSealed(await SealedBackend.create(root, { deviceId: 'test', unlockKey: random(32), recoveryKey: random(32) }), root); }
  else { await fs.mkdir(root); await vault.open(root); }
  t.after(() => vault.close());
  await vault.create('Private.md', '# Keep private');
  const networks = { resource: async (id, resource) => { assert.equal(id, 'network'); assert.equal(resource, 'resource'); return item; } };
  const library = new NetworkLibrary({ networks, getVault: () => vault, trash: file => fs.rm(file),
    storage: vault => vault.createBytes ? vault : require('../src/main/networks/localVault').storage(vault) });
  return { library, vault, dir, item };
}
const item = files => ({ kind: 'work', title: 'Submitted work', body: '', revision: 1, files });
const file = (path, content) => ({ path, base64: Buffer.from(content).toString('base64') });

test('previewing notes and PDFs writes nothing; Add copies only the reviewed files', async t => {
  const source = item([file('Note.md', '# Submitted note'), file('Paper.pdf', '%PDF-1.4\nfixture')]);
  const f = await fixture(t, source), preview = await f.library.preview('network', 'resource');
  assert.equal(preview.files[0].text, '# Submitted note'); assert.equal(preview.files[1].type, 'pdf');
  assert.deepEqual((await f.vault.tree()).map(n => n.path), ['Private.md']);
  const added = await f.library.add(preview.token);
  const read = p => f.vault.readBytes ? f.vault.readBytes(p) : fs.readFile(f.vault.resolve(p));
  assert.equal((await read(added.folder + '/Note.md')).toString(), '# Submitted note');
  assert.equal((await read(added.folder + '/Paper.pdf')).toString(), '%PDF-1.4\nfixture');
  assert.equal((await f.vault.read('Private.md')).content, '# Keep private');
  await assert.rejects(f.library.add(preview.token), /preview again/);
});

async function packageItem(dir, secret = null, oversized = false) {
  const bytes = Buffer.from(oversized ? 'x'.repeat(6 * 1024 ** 2) : '# A vault note');
  const pkg = path.join(dir, 'Shared.integravault');
  await writePackage(pkg, { kind: 'vault', title: 'Shared vault' }, [{ path: 'Research/Start.md', size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), read: () => bytes }], secret);
  return { ...item([file('Shared.integravault', await fs.readFile(pkg))]), kind: 'vault-template' };
}

test('vault submissions expose a checked file tree and note contents before import', async t => {
  const source = item([]), f = await fixture(t, source); Object.assign(source, await packageItem(f.dir));
  const preview = await f.library.preview('network', 'resource');
  assert.equal(preview.files[0].path, 'Research/Start.md'); assert.equal(preview.files[0].text, '# A vault note');
  assert.deepEqual((await f.vault.tree()).map(n => n.path), ['Private.md']);
  const added = await f.library.add(preview.token); assert.equal(added.files, 1);
});

test('sealed vault previews require the passphrase and enforce expansion limits', async t => {
  const source = item([]), f = await fixture(t, source); Object.assign(source, await packageItem(f.dir, { passphrase: 'preview test passphrase' }));
  assert.equal((await f.library.preview('network', 'resource')).locked, true);
  await assert.rejects(f.library.preview('network', 'resource', { passphrase: 'wrong' }));
  const preview = await f.library.preview('network', 'resource', { passphrase: 'preview test passphrase' });
  assert.equal(preview.files[0].text, '# A vault note');
  Object.assign(source, await packageItem(f.dir, null, true));
  await assert.rejects(f.library.preview('network', 'resource'), /preview limit/);
});

test('changed submissions and switched local vaults cannot reuse a preview token', async t => {
  const source = item([file('Note.md', '# Original')]), f = await fixture(t, source);
  let preview = await f.library.preview('network', 'resource'); source.revision++;
  await assert.rejects(f.library.add(preview.token), /Submission changed/);
  preview = await f.library.preview('network', 'resource'); f.vault.generation++;
  await assert.rejects(f.library.add(preview.token), /Vault changed/);
});

test('Add writes through the encrypted vault storage seam', async t => {
  const f = await fixture(t, item([file('Note.md', '# Encrypted local copy')]), true);
  const preview = await f.library.preview('network', 'resource');
  const added = await f.library.add(preview.token);
  assert.equal((await f.vault.read(added.folder + '/Note.md')).content, '# Encrypted local copy');
  assert.equal((await f.vault.read('Private.md')).content, '# Keep private');
});

test('gallery previews do not issue import tokens or evict a reviewed import', async t => {
  const f = await fixture(t, item([file('Note.md', '# A real preview')]));
  const reviewed = await f.library.preview('network', 'resource');
  for (let n = 0; n < 6; n++) {
    const thumbnail = await f.library.preview('network', 'resource', { thumbnail: true });
    assert.equal(thumbnail.token, null);
    assert.equal(thumbnail.files[0].text, '# A real preview');
  }
  const added = await f.library.add(reviewed.token);
  assert.equal(added.files, 1);
});
