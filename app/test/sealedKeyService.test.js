'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { KeyService } = require('../src/main/sealed/keyService');
const { registerKeys } = require('../src/main/keysIpc');

const KDF = { opslimit: 1, memlimit: 8 * 1024 * 1024 };
const keychain = () => { const items = new Map(); let n = 0; return { items, encrypt: async v => { const id = `kc${n++}`; items.set(id, v); return id; }, decrypt: async id => items.get(id) }; };
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'keysvc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const protection = keychain();
  return { dir, load: () => KeyService.create({ dir, protection, kdf: KDF }) };
}

test('a vault made while unlocked opens after a restart and unlock, and is refused while locked', async t => {
  const s = await setup(t);
  const service = await s.load();
  await service.setup({ passcode: 'letmein' });
  const vaultDir = path.join(s.dir, 'v');
  assert.equal(await service.isSealed(vaultDir), false);
  const made = await service.createVault(vaultDir);
  await made.writeFile?.('Hello.md', Buffer.from('hi')).catch(() => {});
  const vaultId = made.vaultId;
  await made.close();
  assert.equal(await service.isSealed(vaultDir), true);
  const events = [];
  service.on('locked', () => events.push('locked'));
  let flushed = 0;
  service.onBeforeLock(async () => { flushed += 1; throw new Error('a failing hook must not stop the lock'); });
  await service.lock();
  assert.deepEqual([flushed, events, service.status().locked], [1, ['locked'], true]);
  assert.throws(() => service.openVault(vaultDir), { code: 'locked' });
  const again = await s.load();
  await assert.rejects(again.unlock({ passcode: 'wrong' }), { code: 'passcode' });
  await again.unlock({ passcode: 'letmein' });
  const reopened = await again.openVault(vaultDir);
  assert.equal(reopened.vaultId, vaultId);
  await reopened.close();
});

test('the window calls return status and the one-time recovery key, never key bytes, and errors keep their code', async t => {
  const s = await setup(t);
  const handlers = new Map();
  registerKeys(s.load(), { handle: (channel, fn) => handlers.set(channel, fn) });
  const call = (name, input) => handlers.get(`keys:${name}`)({}, input);
  assert.deepEqual(await call('status'), { initialised: false, hasPasscode: false, locked: true, waitMs: 0 });
  const out = await call('setup', { passcode: 'abcdef' });
  assert.match(out.recoveryKey, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  assert.equal(out.status.locked, false);
  assert.equal((await call('lock')).locked, true);
  await assert.rejects(call('unlock', { passcode: 'nope' }), { code: 'passcode', waitMs: 0 });
  assert.equal((await call('unlock', { passcode: 'abcdef' })).locked, false);
  assert.equal((await call('setPasscode', { passcode: '', current: 'abcdef' })).hasPasscode, false);
  const text = JSON.stringify(await call('status'));
  assert.ok(!/ak|dmk|rk/.test(Object.keys(JSON.parse(text)).join()));
});

test('the launcher copies a recovery key through the native clipboard', () => {
  const handlers = new Map(), copied = [];
  registerKeys(Promise.resolve({}), { handle: (name, fn) => handlers.set(name, fn) }, { writeText: (value) => copied.push(value) });
  const copy = handlers.get('launcher:copyRecovery');
  const key = Array(13).fill('ABCD').join('-');
  assert.deepEqual(copy({}, key), { copied: true });
  assert.deepEqual(copied, [key]);
  assert.deepEqual(copy({}, 'bad'), { error: 'Recovery key unavailable' });
  assert.deepEqual(copied, [key]);
});

test('Vault.open takes a sealed folder through the key service and a plain one as before; sealed is refused while locked', async t => {
  const { Vault } = require('../src/main/vault');
  const { isSealedDir } = require('../src/main/sealed/keyService');
  const s = await setup(t);
  const service = await s.load();
  await service.setup();
  const sealedDir = path.join(s.dir, 'sealed'), plainDir = path.join(s.dir, 'plain');
  await (await service.createVault(sealedDir)).close();
  await fs.mkdir(plainDir);
  await fs.writeFile(path.join(plainDir, 'A.md'), 'plain');
  const vault = new Vault();
  vault.sealedOpener = { isSealed: isSealedDir, openVault: async d => service.openVault(d) };
  t.after(() => vault.close());
  await vault.open(plainDir);
  assert.equal(vault.sealed, null);
  await vault.open(sealedDir);
  assert.ok(vault.sealed);
  await vault.create('Sealed.md', 'secret text');
  assert.equal((await vault.read('Sealed.md')).content, 'secret text');
  assert.ok(!(await fs.readdir(sealedDir)).includes('Sealed.md'));
  await vault.close();
  await service.lock();
  await assert.rejects(vault.open(sealedDir), { code: 'locked' });
  assert.equal(vault.isOpen, false);
});

test('a new vault is sealed only once the keys are set up and unlocked', async t => {
  const { sealNewVault } = require('../src/main/keysIpc');
  const s = await setup(t);
  const service = await s.load();
  const seal = sealNewVault(Promise.resolve(service));
  const before = path.join(s.dir, 'before');
  await fs.mkdir(before);
  assert.equal(await seal(before), false);
  assert.deepEqual(await fs.readdir(before), []);
  await service.setup({});
  const made = path.join(s.dir, 'made');
  await fs.mkdir(made);
  assert.equal(await seal(made), true);
  assert.equal(await service.isSealed(made), true);
  await service.lock();
  const locked = path.join(s.dir, 'locked');
  await fs.mkdir(locked);
  assert.equal(await seal(locked), false);
});

test('sealing a new vault when the key file is damaged leaves the folder plain', async () => {
  const { sealNewVault } = require('../src/main/keysIpc');
  assert.equal(await sealNewVault(Promise.reject(new Error('damaged')))('/nowhere'), false);
});

test('the launch window may only set up, unlock and ask status; errors come back as plain objects with the wait', async t => {
  const s = await setup(t);
  const handlers = new Map();
  registerKeys(s.load(), { handle: (channel, fn) => handlers.set(channel, fn) });
  const call = (op, input) => handlers.get('launcher:keys')({}, op, input);
  assert.equal((await call('status')).initialised, false);
  assert.match((await call('setup', { passcode: 'abcdef' })).recoveryKey, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  assert.deepEqual(await call('lock'), { error: 'That did not work' });      // lock is not a launch-window call
  await handlers.get('keys:lock')({}, {});
  const wrong = await call('unlock', { passcode: 'nope' });
  assert.equal(wrong.code, 'passcode');
  assert.equal(typeof wrong.waitMs, 'number');
  assert.equal((await call('unlock', { passcode: 'abcdef' })).locked, false);
});

test('a required before-lock hook that fails stops the lock; an optional one does not', async t => {
  const s = await setup(t);
  const service = await s.load();
  await service.setup({ passcode: 'letmein' });
  const off = service.onBeforeLock(async () => { throw new Error('unsaved'); }, { required: true });
  await assert.rejects(service.lock(), /unsaved/);
  assert.equal(service.status().locked, false);
  off();
  await service.lock();
  assert.equal(service.status().locked, true);
});
