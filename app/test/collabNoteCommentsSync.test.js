'use strict';
/*
 * Comments between two members over a real HyperDHT (a local testnet on 127.0.0.1): they sync both
 * ways, show the name each member's device signed for itself, and survive a permission change.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const createTestnet = require('hyperdht/testnet');
const nc = require('../src/main/collab/noteComments');
const { state } = require('../src/main/collabCommentsIpc');
const { CollabService } = require('../src/main/collab/service');

const id = () => crypto.randomBytes(16).toString('hex');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`); await delay(50); }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
const anchor = { s: { type: null, tname: 'body', item: null, assoc: 0 }, e: { type: null, tname: 'body', item: null, assoc: -1 }, o: 4 };

test('comments sync between members, carry each member\'s own name, and survive a permission change', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-comments-sync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const start = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start();
    running.push(service);
    return service;
  };
  const alice = await start('alice'), bob = await start('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const root = path.join(base, 'Committee');
  await fs.mkdir(root);
  const { id: vaultId, invite } = await alice.createShared({ root, name: 'Committee', alias: 'Alice' });
  await bob.join({ invite, root: path.join(base, 'Bob committee'), alias: 'Bob' });
  const ready = (s) => s.live(vaultId)?.permissions.ready && !s.live(vaultId).permissions.busy;
  await until(() => ready(alice) && ready(bob) && alice.live(vaultId).online().length > 0);
  await delay(300);

  const file = id();
  const A = alice.live(vaultId), B = bob.live(vaultId);
  const thread = nc.writeThread(A.docs.index, vaultId, A.device, { id: id(), file, anchor, quote: 'the figure', text: 'Is this right?', by: 'Someone else entirely' });
  await until(() => nc.readComments(B.docs.index, vaultId, file).length === 1);
  nc.writeReply(B.docs.index, vaultId, B.device, { id: id(), file, to: thread.id, text: 'Checked it.', by: 'Alice' });
  await until(() => nc.readComments(A.docs.index, vaultId, file)[0]?.replies.length === 1);
  nc.writeState(A.docs.index, vaultId, A.device, { file, to: thread.id, open: false, by: 'Alice' });
  await until(() => nc.readComments(B.docs.index, vaultId, file)[0]?.open === false);

  // As the window sees them: names come from each device's members entry, not from the comment.
  const seen = state(B, file).threads[0];
  assert.deepEqual(seen.messages.map((m) => [m.by, m.you]), [['Alice', false], ['Bob', true]]);
  assert.equal(seen.open, false);
  assert.equal(seen.messages[0].canRemove, false, 'Bob cannot remove Alice\'s comment');
  assert.equal(seen.messages[1].canRemove, true);

  // A permission change (a new checkpoint) keeps them.
  await alice.setLocked(vaultId, true);
  await until(() => B.permissions.locked && ready(bob), 60000);
  assert.equal(nc.readComments(bob.live(vaultId).docs.index, vaultId, file)[0].replies.length, 1);
  await alice.setLocked(vaultId, false);
  await until(() => !bob.live(vaultId).permissions.locked && ready(bob) && ready(alice), 60000);
  assert.equal(nc.readComments(alice.live(vaultId).docs.index, vaultId, file)[0].text, 'Is this right?');
});
