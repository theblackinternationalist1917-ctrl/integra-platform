'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { KeyService } = require('../src/main/sealed/keyService');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const recoveryText = require('../src/main/sealed/recoveryKey');

const KDF = { opslimit: 1, memlimit: 8 * 1024 * 1024 };
const keychain = () => { const items = new Map(); let n = 0; return { encrypt: async (v) => { const id = `kc${n++}`; items.set(id, v); return id; }, decrypt: async (id) => items.get(id) }; };

async function world(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rewrap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = await KeyService.create({ dir: root, protection: keychain(), kdf: KDF });
  const { recoveryKey } = await service.setup({ passcode: 'letmein' });
  const dirs = [path.join(root, 'one'), path.join(root, 'two'), path.join(root, 'plain')];
  for (const d of dirs.slice(0, 2)) await (await service.createVault(d)).close();
  await fs.mkdir(dirs[2]);
  service.vaultDirs = async () => dirs;
  const opens = async (dir, text) => { try { await (await SealedBackend.open(dir, { deviceId: 'other', recoveryKey: recoveryText.decode(text) })).close(); return true; } catch { return false; } };
  return { root, service, recoveryKey, dirs, opens };
}

test('a new recovery key reaches every sealed vault and the old one stops working', async (t) => {
  const w = await world(t);
  const out = await w.service.regenerateRecovery({ current: 'letmein' });
  assert.deepEqual(out.left, []);
  for (const dir of w.dirs.slice(0, 2)) {
    assert.equal(await w.opens(dir, out.recoveryKey), true);
    assert.equal(await w.opens(dir, w.recoveryKey), false);
  }
  await w.service.lock();
  await w.service.unlockWithRecovery(out.recoveryKey, { passcode: 'letmein' });
});

test('a vault that cannot be reached stops the change before anything is written', async (t) => {
  const w = await world(t);
  await fs.rm(w.dirs[1], { recursive: true });
  const before = await fs.readFile(path.join(w.root, 'keys.json'), 'utf8');
  await assert.rejects(w.service.regenerateRecovery({ current: 'letmein' }), { code: 'unreachable', message: /two/ });
  assert.equal(await fs.readFile(path.join(w.root, 'keys.json'), 'utf8'), before);
  assert.equal(await w.opens(w.dirs[0], w.recoveryKey), true);
});

test('a wrong passcode changes nothing in any vault', async (t) => {
  const w = await world(t);
  await assert.rejects(w.service.regenerateRecovery({ current: 'nope' }), { code: 'passcode' });
  assert.equal(await w.opens(w.dirs[0], w.recoveryKey), true);
});

test('stopping after the vaults gained the new key leaves old and new both working', async (t) => {
  const w = await world(t);
  const { planRewrap } = require('../src/main/sealed/recoveryRewrap');
  const plan = await planRewrap(w.service.vaultDirs, w.service.backendKeys());
  const fresh = Buffer.alloc(32, 7);
  await plan.add(fresh);
  plan.forget();
  const text = recoveryText.encode(fresh);
  for (const dir of w.dirs.slice(0, 2)) { assert.equal(await w.opens(dir, text), true); assert.equal(await w.opens(dir, w.recoveryKey), true); }
});
