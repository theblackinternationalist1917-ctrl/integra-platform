'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Keyring } = require('../src/main/sealed/keyring');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

const KDF = { opslimit: 1, memlimit: 8 * 1024 * 1024 };
const keychain = () => { const items = new Map(); let n = 0; return {
  items, encrypt: async v => { const id = `kc${n++}`; items.set(id, v); return id; }, decrypt: async id => { if (!items.has(id)) throw new Error('gone'); return items.get(id); } }; };
const noKeychain = { encrypt: async () => { throw new Error('Secure credential storage is unavailable'); }, decrypt: async () => { throw new Error('unavailable'); } };

async function setup(t, { protection = keychain(), clock = { now: 1000 } } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'keyring-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = { dir, protection, kdf: KDF, now: () => clock.now };
  return { dir, protection, clock, options, load: () => Keyring.load(options) };
}

test('setup makes the keys, shows a recovery key once, and a restart unlocks with no passcode', async t => {
  const s = await setup(t);
  const ring = await s.load();
  assert.equal(ring.initialised, false);
  const { recoveryKey } = await ring.setup();
  assert.match(recoveryKey, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  assert.equal(ring.locked, false);
  const vaultKey = Buffer.from(ring.vaultKey);
  const again = await s.load();
  assert.equal(again.locked, true);
  assert.throws(() => again.appKey, /locked/);
  await again.unlock();
  assert.deepEqual(again.vaultKey, vaultKey);
  again.lock();
  assert.throws(() => again.vaultKey, /locked/);
  const text = await fs.readFile(path.join(s.dir, 'keys.json'), 'utf8');
  assert.ok(!text.includes(vaultKey.toString('base64')) && !text.includes(vaultKey.toString('hex')));
});

test('a passcode is needed, wrong ones are slowed and the count survives a restart, nothing is wiped', async t => {
  const s = await setup(t);
  const ring = await s.load();
  await ring.setup({ passcode: 'hunter22' });
  ring.lock();
  const fresh = await s.load();
  await assert.rejects(fresh.unlock(), { code: 'passcode' });
  for (let i = 0; i < 3; i++) await assert.rejects(fresh.unlock({ passcode: 'nope' }), { code: 'passcode' });
  const slowed = await s.load();                                  // restart: the counter is on disk
  await assert.rejects(slowed.unlock({ passcode: 'hunter22' }), e => e.code === 'wait' && e.waitMs === 1000);
  s.clock.now += 1001;
  await slowed.unlock({ passcode: 'hunter22' });
  assert.equal(slowed.locked, false);
  assert.equal(slowed.waitMs, 0);
  slowed.lock();
  for (let i = 0; i < 7; i++) { s.clock.now += 100000; await assert.rejects(slowed.unlock({ passcode: 'x' }), { code: 'passcode' }); }
  assert.equal(slowed.waitMs, 60000);
  s.clock.now += 60001;
  await slowed.unlock({ passcode: 'hunter22' });                  // still opens: attempts never wipe
});

test('changing and removing the passcode keeps the same vault key, so no vault header is touched', async t => {
  const s = await setup(t);
  const ring = await s.load();
  await ring.setup();
  const vaultKey = Buffer.from(ring.vaultKey);
  await ring.setPasscode('first pass');
  await ring.setPasscode('second pass', { current: 'first pass' });
  await assert.rejects(ring.setPasscode('third', { current: 'first pass' }), { code: 'passcode' });
  ring.lock();
  const next = await s.load();
  await assert.rejects(next.unlock({ passcode: 'first pass' }), { code: 'passcode' });
  s.clock.now += 100000;
  await next.unlock({ passcode: 'second pass' });
  assert.deepEqual(next.vaultKey, vaultKey);
  await next.setPasscode('', { current: 'second pass' });
  next.lock();
  const last = await s.load();
  assert.equal(last.hasPasscode, false);
  await last.unlock();
  assert.deepEqual(last.vaultKey, vaultKey);
});

test('the recovery key opens a computer whose keychain item is gone, and old keys stop working when it is replaced', async t => {
  const s = await setup(t);
  const ring = await s.load();
  const { recoveryKey } = await ring.setup({ passcode: 'abc123' });
  const appKey = Buffer.from(ring.appKey);
  s.protection.items.clear();                                      // a reinstall or a new Mac
  const lost = await s.load();
  await assert.rejects(lost.unlock({ passcode: 'abc123' }), { code: 'keychain', message: /use the recovery key/ });
  await assert.rejects(lost.unlockWithRecovery('AAAA-AAAA'), { code: 'bad-key' });
  await assert.rejects(lost.unlockWithRecovery(recoveryKey.replace(/^..../, 'AAAA')), { code: 'recovery' });
  await lost.unlockWithRecovery(recoveryKey.toLowerCase().replace(/-/g, ' '), { passcode: 'newpass' });
  assert.deepEqual(lost.appKey, appKey);
  lost.lock();
  const after = await s.load();
  await after.unlock({ passcode: 'newpass' });
  assert.deepEqual(after.appKey, appKey);
  const { recoveryKey: replaced } = await after.regenerateRecovery({ current: 'newpass' });
  assert.notEqual(replaced, recoveryKey);
  await assert.rejects(after.regenerateRecovery({ current: 'wrong' }), { code: 'passcode' });
  const check = await s.load();
  await assert.rejects(check.unlockWithRecovery(recoveryKey), { code: 'recovery' });
  await check.unlockWithRecovery(replaced);
  assert.deepEqual(check.appKey, appKey);
});

test('without a protected key store a passcode is required, and it alone opens the keys', async t => {
  const s = await setup(t, { protection: noKeychain });
  const ring = await s.load();
  await assert.rejects(ring.setup(), { code: 'passcode-required' });
  await ring.setup({ passcode: 'only pass' });
  ring.lock();
  const next = await s.load();
  await next.unlock({ passcode: 'only pass' });
  await assert.rejects(next.setPasscode('', { current: 'only pass' }), { code: 'passcode-required' });
});

test('a damaged key file is set aside and refused, never read as a fresh install', async t => {
  const s = await setup(t);
  await fs.writeFile(path.join(s.dir, 'keys.json'), '{"format": "integra-keys", "dev');
  await assert.rejects(s.load(), { code: 'unreadable' });
  assert.ok((await fs.readdir(s.dir)).some(n => n.startsWith('keys.json.unreadable-')));
  assert.equal((await s.load()).initialised, false);               // only now is there nothing: the damaged copy is kept
});

test('a vault sealed under the vault key opens again after a passcode change and after recovery', async t => {
  const s = await setup(t);
  const ring = await s.load();
  const { recoveryKey } = await ring.setup();
  const dir = path.join(s.dir, 'vault');
  const backend = await SealedBackend.create(dir, { deviceId: ring.deviceId, unlockKey: ring.vaultKey, recoveryKey: random(32) });
  await backend.write('a.md', 'hello', { mtime: 1 });
  await backend.close();
  await ring.setPasscode('p4ss code');
  ring.lock();
  s.protection.items.clear();
  const lost = await s.load();
  await lost.unlockWithRecovery(recoveryKey);
  const reopened = await SealedBackend.open(dir, { deviceId: lost.deviceId, unlockKey: lost.vaultKey });
  assert.equal((await reopened.read('a.md')).toString(), 'hello');
  await reopened.close();
});

test('a vault made with the ring\'s recovery key opens with the written-down key, also after the key is replaced', async t => {
  const s = await setup(t);
  const ring = await s.load();
  const { recoveryKey } = await ring.setup();
  const dir = path.join(s.dir, 'vault');
  const backend = await SealedBackend.create(dir, { deviceId: ring.deviceId, unlockKey: ring.vaultKey, recoveryKey: ring.recoveryKey });
  await backend.close();
  const recoveryText = require('../src/main/sealed/recoveryKey');
  const viaText = await SealedBackend.open(dir, { deviceId: 'other', recoveryKey: recoveryText.decode(recoveryKey) });
  await viaText.close();
  const again = await s.load();
  await again.unlock();
  assert.deepEqual(again.recoveryKey, ring.recoveryKey);              // the unlock entry holds it too
  const { recoveryKey: next } = await again.regenerateRecovery();
  const header = require('../src/main/sealed/header');
  const head = await header.readHeader(dir);
  const reopened = await SealedBackend.open(dir, { deviceId: again.deviceId, unlockKey: again.vaultKey });
  await header.replaceRecovery(dir, head, { recoveryKey: again.recoveryKey, vbk: reopened.vbk });
  await reopened.close();
  const viaNew = await SealedBackend.open(dir, { deviceId: 'other', recoveryKey: recoveryText.decode(next) });
  await viaNew.close();
  await assert.rejects(SealedBackend.open(dir, { deviceId: 'other', recoveryKey: recoveryText.decode(recoveryKey) }), { code: 'locked' });
});
