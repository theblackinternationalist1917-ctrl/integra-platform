'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { osCredentialProtection } = require('../src/main/credentialProtection');

const UNAVAILABLE = 'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.';
const encrypted = Buffer.from('v10fixture');
function fixture(overrides = {}, platform = 'darwin') {
  let syncReads = 0;
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async () => { throw new Error(UNAVAILABLE); },
    isEncryptionAvailable: () => true,
    decryptString: bytes => { syncReads++; assert.deepEqual(bytes, encrypted); return 'saved creator key'; },
    ...overrides,
  };
  return { protection: osCredentialProtection({ storage: () => safeStorage, platform, ready: async () => {} }), syncReads: () => syncReads };
}

test('startup waits for Electron readiness before consulting secure storage', async () => {
  let release, reads = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const protection = osCredentialProtection({ platform: 'darwin', ready: () => waiting, storage: () => {
    reads++; return { isAsyncEncryptionAvailable: async () => true, decryptStringAsync: async () => ({ result: 'ready key' }) };
  } });
  const reading = protection.decrypt(encrypted.toString('base64'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  release();
  assert.equal(await reading, 'ready key');
});

test('an unavailable macOS async provider reads the existing v10 key through OS-backed storage', async () => {
  const f = fixture();
  assert.equal(await f.protection.decrypt(encrypted.toString('base64')), 'saved creator key');
  assert.equal(f.syncReads(), 1);
});

test('healthy async storage stays asynchronous', async () => {
  const f = fixture({ decryptStringAsync: async () => ({ result: 'saved creator key' }) });
  assert.equal(await f.protection.decrypt(encrypted.toString('base64')), 'saved creator key');
  assert.equal(f.syncReads(), 0);
});

test('corrupt ciphertext, other platforms and an unavailable OS store never use the recovery path', async () => {
  for (const [overrides, platform, value, message] of [
    [{ decryptStringAsync: async () => { throw new Error('Bad ciphertext'); } }, 'darwin', encrypted, /Bad ciphertext/],
    [{}, 'linux', encrypted, /Secure credential storage/],
    [{}, 'win32', encrypted, /temporarily unavailable/],
    [{ isEncryptionAvailable: () => false }, 'darwin', encrypted, /temporarily unavailable/],
    [{}, 'darwin', Buffer.from('v20unsupported'), /temporarily unavailable/],
    [{ getSelectedStorageBackend: () => 'basic_text' }, 'linux', encrypted, /Secure credential storage/],
  ]) {
    const f = fixture(overrides, platform);
    await assert.rejects(f.protection.decrypt(value.toString('base64')), message);
    assert.equal(f.syncReads(), 0);
  }
});

test('Linux uses the checked synchronous backend behind the asynchronous wrapper', async () => {
  const f = fixture({ getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from('v10' + value),
    encryptStringAsync: () => { throw new Error('Wrong API'); },
    isAsyncEncryptionAvailable: () => { throw new Error('Wrong API'); },
  }, 'linux');
  assert.equal(await f.protection.encrypt('key'), Buffer.from('v10key').toString('base64'));
  assert.equal(await f.protection.decrypt(encrypted.toString('base64')), 'saved creator key');
  assert.equal(f.syncReads(), 1);
});

test('Linux refuses missing, unknown, plaintext and locked backends', async () => {
  for (const backend of [undefined, 'unknown', 'basic_text', 'kwallet6']) {
    const f = fixture({ getSelectedStorageBackend: () => backend, isEncryptionAvailable: () => backend !== 'kwallet6' }, 'linux');
    await assert.rejects(f.protection.decrypt(encrypted.toString('base64')), /Secure credential storage/);
    await assert.rejects(f.protection.encrypt('new key'), /Secure credential storage/);
    assert.equal(f.syncReads(), 0);
  }
});

test('Keychain refusing both APIs fails closed without returning or replacing a key', async () => {
  const f = fixture({ decryptString: () => { throw new Error('Keychain access denied'); } });
  await assert.rejects(f.protection.decrypt(encrypted.toString('base64')), /Keychain access denied/);
});
