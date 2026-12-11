'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCredentialStore } = require('../src/main/localCredentials');
const { assertPrivate, writePrivate } = require('./privateFixture');

test('local keys are private, never returned to the UI, and only reach their saved host', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-credentials-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'credentials.json');
  const store = createCredentialStore(file);
  await store.set('OPENCODE_GO_API_KEY', 'oc_sk_test-value', 'https://opencode.ai/zen/go/v1');
  await store.set('TYPESAFE_API_KEY', 'apikey_test-value', 'https://api.typesafe.ai');
  await assertPrivate(file);
  assert.deepEqual(await store.status(['OPENCODE_GO_API_KEY', 'TYPESAFE_API_KEY']),
    { OPENCODE_GO_API_KEY: true, TYPESAFE_API_KEY: true });
  assert.deepEqual(await store.environment({ key_env: 'OPENCODE_GO_API_KEY', base_url: 'https://opencode.ai/zen/go/v1' }),
    { OPENCODE_GO_API_KEY: 'oc_sk_test-value', TYPESAFE_API_KEY: 'apikey_test-value',
      INTEGRA_CREDENTIAL_BINDINGS: JSON.stringify({ OPENCODE_GO_API_KEY: 'opencode.ai', TYPESAFE_API_KEY: 'api.typesafe.ai' }) });
  assert.deepEqual(await store.environment({ key_env: 'OPENCODE_GO_API_KEY', base_url: 'https://other.example/v1' }),
    { TYPESAFE_API_KEY: 'apikey_test-value', INTEGRA_CREDENTIAL_BINDINGS: JSON.stringify({ TYPESAFE_API_KEY: 'api.typesafe.ai' }) });
  await store.delete('OPENCODE_GO_API_KEY');
  assert.deepEqual(await store.environment({}), { TYPESAFE_API_KEY: 'apikey_test-value', INTEGRA_CREDENTIAL_BINDINGS: JSON.stringify({ TYPESAFE_API_KEY: 'api.typesafe.ai' }) });
});

test('one credential name cannot serve incompatible provider and verifier hosts', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-binding-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createCredentialStore(path.join(dir, 'credentials.json'));
  await store.set('PROBE_API_KEY', 'FAKE_AUDIT_KEY_ONLY', 'https://trusted.example/v1');
  await assert.rejects(store.environment({ key_env: 'PROBE_API_KEY', base_url: 'https://trusted.example/v1',
    verifier: 'model', verifier_key_env: 'PROBE_API_KEY', verifier_base_url: 'https://other.example/v1' }), /separate credential names/);
  const same = await store.environment({ key_env: 'PROBE_API_KEY', base_url: 'https://trusted.example/v1',
    verifier: 'model', verifier_key_env: 'PROBE_API_KEY', verifier_base_url: 'https://trusted.example/v2' });
  assert.equal(same.PROBE_API_KEY, 'FAKE_AUDIT_KEY_ONLY');
  assert.equal(JSON.parse(same.INTEGRA_CREDENTIAL_BINDINGS).PROBE_API_KEY, 'trusted.example');
});

test('a saved host mismatch never falls back to an inherited value', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-binding-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const before = process.env.PROBE_API_KEY;
  process.env.PROBE_API_KEY = 'FAKE_INHERITED_ONLY';
  t.after(() => { if (before === undefined) delete process.env.PROBE_API_KEY; else process.env.PROBE_API_KEY = before; });
  const store = createCredentialStore(path.join(dir, 'credentials.json'));
  const explicit = await store.environment({ key_env: 'PROBE_API_KEY', base_url: 'https://trusted.example' });
  assert.equal(explicit.PROBE_API_KEY, 'FAKE_INHERITED_ONLY');
  assert.equal(JSON.parse(explicit.INTEGRA_CREDENTIAL_BINDINGS).PROBE_API_KEY, 'trusted.example');
  await store.set('PROBE_API_KEY', 'FAKE_SAVED_KEY_ONLY', 'https://trusted.example');
  const wrong = await store.environment({ key_env: 'PROBE_API_KEY', base_url: 'https://other.example' });
  assert.equal(wrong.PROBE_API_KEY, undefined);
  assert.equal(JSON.parse(wrong.INTEGRA_CREDENTIAL_BINDINGS).PROBE_API_KEY, undefined);
});

// Authenticated encryption stands in for the OS provider in Node tests; the real
// Electron smoke uses safeStorage with Chromium's isolated mock Keychain.
function protection() {
  const crypto = require('node:crypto'), key = crypto.randomBytes(32);
  return {
    async encrypt(value) {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
    },
    async decrypt(value) {
      const bytes = Buffer.from(value, 'base64'), decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
test('OS-protected credentials migrate existing plaintext and remain private across concurrent saves', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-protected-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'credentials.json');
  await writePrivate(file, JSON.stringify({ OPENCODE_GO_API_KEY: { value: 'FAKE_LEGACY_ONLY', host: 'opencode.ai' } }));
  const seal = protection(), store = createCredentialStore(file, seal);
  const env = await store.environment({});
  assert.equal(env.OPENCODE_GO_API_KEY, 'FAKE_LEGACY_ONLY');
  assert.equal((await fs.readFile(file, 'utf8')).includes('FAKE_LEGACY_ONLY'), false);
  await Promise.all([store.set('TYPESAFE_API_KEY', 'FAKE_JEV_ONLY', 'https://api.typesafe.ai'),
    store.set('OTHER_KEY', 'FAKE_OTHER_ONLY', 'https://other.example')]);
  const persisted = await fs.readFile(file, 'utf8');
  assert.equal(persisted.includes('FAKE_'), false);
  await assertPrivate(file);
  const reopened = createCredentialStore(file, seal);
  assert.equal((await reopened.environment({})).TYPESAFE_API_KEY, 'FAKE_JEV_ONLY');
  assert.equal((await reopened.status(['OTHER_KEY'])).OTHER_KEY, true);
  await reopened.delete('OPENCODE_GO_API_KEY');
  assert.equal((await reopened.status(['OPENCODE_GO_API_KEY'])).OPENCODE_GO_API_KEY, false);
});
test('unavailable protection cannot silently save plaintext and status does not decrypt', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-protected-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'credentials.json');
  const store = createCredentialStore(file, { encrypt: async () => { throw new Error('locked'); }, decrypt: async () => { throw new Error('must not decrypt for status'); } });
  await assert.rejects(store.set('PROBE_KEY', 'FAKE_TEST_ONLY', 'https://api.example'), /locked/);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await writePrivate(file, JSON.stringify({ PROBE_KEY: { host: 'api.example', encrypted: 'ZmFrZQ==' } }));
  assert.deepEqual(await store.status(['PROBE_KEY']), { PROBE_KEY: true });
});
test('private credential storage rejects linked files and malformed names', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-protected-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'credentials.json'), outside = path.join(dir, 'outside');
  await fs.writeFile(outside, '{}', { mode: 0o600 }); await fs.symlink(outside, file);
  const store = createCredentialStore(file, protection());
  await assert.rejects(store.status(['PROBE_KEY']));
  await assert.rejects(store.set('PROBE_KEY\n', 'FAKE_TEST_ONLY', 'https://api.example'));
});

test('the Expand key reaches the engine bound to api.expand.ai, and only when saved for it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-expand-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createCredentialStore(path.join(dir, 'credentials.json'));
  await store.set('EXPAND_API_KEY', 'xpnd_test-value', 'https://api.expand.ai');
  const env = await store.environment({});
  assert.equal(env.EXPAND_API_KEY, 'xpnd_test-value');
  assert.equal(JSON.parse(env.INTEGRA_CREDENTIAL_BINDINGS).EXPAND_API_KEY, 'api.expand.ai');
  await store.set('EXPAND_API_KEY', 'xpnd_test-value', 'https://elsewhere.example');
  assert.equal((await store.environment({})).EXPAND_API_KEY, undefined);
});
