'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createSecretStore } = require('../src/main/collab/secrets');
const { assertPrivate, assertPrivateDir, loosen, tighten, writePrivate } = require('./privateFixture');

/** Stands in for the OS key store: reversible, but visibly not plain text on disk. */
const mockProtection = {
  encrypt: async (value) => Buffer.from(`sealed:${value}`).toString('base64'),
  decrypt: async (value) => Buffer.from(value, 'base64').toString().replace(/^sealed:/, ''),
};

async function dir(t) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-collab-secrets-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  return d;
}

test('device and vault keys are stored encrypted in a private file and survive a restart', async (t) => {
  const file = path.join(await dir(t), 'collab', 'secrets.json');
  const store = createSecretStore(file, mockProtection);
  const device = await store.device();
  assert.equal(device.publicKey.length, 32);
  assert.ok((await store.device()).publicKey.equals(device.publicKey), 'made once');
  const id = 'ab'.repeat(16), key = Buffer.alloc(32, 9), admin = Buffer.alloc(64, 4);
  await store.setVault(id, { key, epoch: 2, adminSecretKey: admin });
  await assertPrivate(file);
  await assertPrivateDir(path.dirname(file));
  const raw = await fs.readFile(file, 'utf8');
  assert.ok(!raw.includes(key.toString('base64')), 'no key in plain text');

  const again = createSecretStore(file, mockProtection);
  assert.ok((await again.device()).secretKey.equals(device.secretKey));
  const vault = await again.vault(id);
  assert.ok(vault.key.equals(key));
  assert.equal(vault.epoch, 2);
  assert.ok(vault.adminSecretKey.equals(admin));
  await again.deleteVault(id);
  assert.equal(await createSecretStore(file, mockProtection).vault(id), null);
});

test('no secure storage, no shared vaults', () => {
  assert.throws(() => createSecretStore('/tmp/x.json', null), /Secure storage is required/);
});

test('a store that is not private, linked, or malformed is refused', async (t) => {
  const d = await dir(t);
  const file = path.join(d, 'secrets.json');
  await fs.writeFile(file, '{}', { mode: 0o644 }); await loosen(file);
  await assert.rejects(createSecretStore(file, mockProtection).device(), /private file/);
  await tighten(file);
  await fs.link(file, path.join(d, 'hard'));
  await assert.rejects(createSecretStore(file, mockProtection).device(), /private file/);
  await fs.rm(path.join(d, 'hard'));
  await writePrivate(file, JSON.stringify({ vaults: { '../x': { encrypted: 'AA==' } } }));
  await assert.rejects(createSecretStore(file, mockProtection).device(), /Invalid shared-vault key store/);
  await fs.rm(file);
  await fs.symlink(path.join(d, 'elsewhere.json'), file);
  await assert.rejects(createSecretStore(file, mockProtection).device(), /ELOOP|symbolic|private/);
});

test('a decryption failure fails closed', async (t) => {
  const file = path.join(await dir(t), 'secrets.json');
  await createSecretStore(file, mockProtection).device();
  const broken = { ...mockProtection, decrypt: async () => '' };
  await assert.rejects(createSecretStore(file, broken).device(), /could not decrypt/);
});
