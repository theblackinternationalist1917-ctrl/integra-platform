'use strict';
/*
 * A removal interrupted part way (Integra quit or crashed after the key change was signed): the
 * creator's computer finishes it on the next start, from its own box in the signed record, rather
 * than staying on a key its members may already have left — which would lock it out of its vault.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const { makeRotation, encodeRotation, readRotation } = require('../src/main/collab/members');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a key change saved but not finished is finished at the next start', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-remove-crash-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const open = () => new CollabService({ dataDir: path.join(base, 'userdata'), protection, trash: (abs) => fs.rm(abs),
    network: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, sweepMs: 700 }).start();
  let alice = await open();
  t.after(async () => { await alice.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const root = path.join(base, 'A'); await fs.mkdir(root);
  const { id } = await alice.createShared({ root, name: 'Team', alias: 'Alice' });
  const secret = await alice.secrets.vault(id), live = alice.live(id);
  const me = live.device.publicKey.toString('hex');
  // Signed and saved, as remove() does first — then the app stopped before saving the new key.
  const key = keys.newVaultKey();
  const rotation = makeRotation({ vaultId: id, epoch: 1, key, removed: [], tickets: [], keep: [me], adminSecretKey: secret.adminSecretKey });
  await live.saveRotation(readRotation(encodeRotation(rotation), live.adminPublicKey, id));
  await alice.close();
  alice = await open();
  const after = await alice.secrets.vault(id);
  assert.equal(after.epoch, 1);
  assert.ok(after.key.equals(key));
  assert.equal(alice.live(id).epoch, 1);
  assert.ok(after.previous.some((p) => p.epoch === 0 && p.key.equals(secret.key)), 'the old key is kept for members still on it');
});
