'use strict';
/*
 * Stage 5 over a real HyperDHT: members sign receipts of what they durably hold, and each can say of another
 * whether its copy is in sync and whether it is a complete offline copy. A receipt a member did not sign is
 * refused, and the acknowledged data survives the sender being killed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const receipts = require('../src/main/collab/receipts');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('a receipt is signed by the device that made it and refused for anyone else, another vault or edited counts', () => {
  const device = keys.newSigningPair(), other = keys.newSigningPair();
  const vault = keys.vaultIdFor(keys.newSigningPair().publicKey), hex = (p) => p.publicKey.toString('hex');
  const make = (signer, patch = {}) => {
    const r = { v: 1, vault, device: hex(device), epoch: 0, authority: 'a'.repeat(64), frontier: 'b'.repeat(64), manifest: 'c'.repeat(64), coverage: { notes: [3, 3], blobs: [1, 2] }, at: 100, sig: '', ...patch };
    const body = Buffer.from(JSON.stringify([receipts.LABEL, r.vault, r.device, r.epoch, r.authority, r.frontier, r.manifest, r.coverage.notes, r.coverage.blobs, r.at]));
    r.sig = keys.sign(body, signer.secretKey).toString('hex');
    return r;
  };
  const good = make(device);
  assert.ok(receipts.verify(good, { vault, device: hex(device) }));
  assert.equal(receipts.verify(make(other), { vault, device: hex(device) }), null, 'signed by another device');
  assert.equal(receipts.verify(good, { vault: keys.vaultIdFor(other.publicKey), device: hex(device) }), null, 'another vault');
  assert.equal(receipts.verify({ ...good, coverage: { notes: [3, 3], blobs: [2, 2] } }, { vault, device: hex(device) }), null, 'an edited coverage');
  assert.equal(receipts.verify({ ...good, coverage: { notes: [4, 3], blobs: [1, 2] } }, { vault, device: hex(device) }), null, 'more held than listed');
});

test('members learn whose copy is in sync, and which copy is complete only once the attachments are held', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-receipts-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set(), macs = {};
  for (const name of ['alice', 'bob']) {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.add(service); macs[name] = await service.start();
  }
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const { alice, bob } = macs;
  const folder = async (name) => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };
  const aRoot = await folder('Alice'), bRoot = await folder('Bob');
  await fs.writeFile(path.join(aRoot, 'Note.md'), 'one\n');
  await fs.writeFile(path.join(aRoot, 'figure.png'), Buffer.from([1, 2, 3, 4, 5]));
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  await bob.join({ invite, root: bRoot, alias: 'Bob' });
  const bobHex = keys.deviceFor(await bob.secrets.device(), id).publicKey.toString('hex');
  const aliceHex = keys.deviceFor(await alice.secrets.device(), id).publicKey.toString('hex');
  await until(async () => (await fs.readFile(path.join(bRoot, 'Note.md'), 'utf8')) === 'one\n');
  await until(async () => (await fs.readFile(path.join(bRoot, 'figure.png'))).length === 5);

  // Bob's signed receipt reaches Alice; once Bob holds everything Alice lists, Alice sees a complete copy.
  await until(() => ['verified', 'complete'].includes(alice.live(id).members().find((m) => m.device === bobHex)?.replica?.state), 30000);
  await until(() => alice.live(id).members().find((m) => m.device === bobHex)?.replica?.state === 'complete', 30000);
  await until(() => bob.live(id).members().find((m) => m.device === aliceHex)?.replica?.state === 'complete', 30000);

  // New text on Alice: until Bob has it and signs again, Alice does not call Bob's copy in sync.
  await fs.writeFile(path.join(aRoot, 'Note.md'), 'one\ntwo\n');
  await until(async () => (await fs.readFile(path.join(bRoot, 'Note.md'), 'utf8')) === 'one\ntwo\n');
  await until(() => alice.live(id).members().find((m) => m.device === bobHex)?.replica?.state === 'complete', 30000);

  // The sender is killed after the acknowledgement: the acknowledged data is on the receiver.
  running.delete(alice); await alice.close();
  assert.equal(await fs.readFile(path.join(bRoot, 'Note.md'), 'utf8'), 'one\ntwo\n');
  assert.deepEqual([...await fs.readFile(path.join(bRoot, 'figure.png'))], [1, 2, 3, 4, 5]);
  const last = bob.live(id).members().find((m) => m.device === aliceHex)?.replica;
  assert.equal(last.state, 'offline');
  assert.equal(last.complete, true, 'the last receipt from Alice was of a complete copy');
});

test('a copy that has the index and the text but not every attachment is in sync, never a complete backup', () => {
  const me = keys.newSigningPair(), peerKey = keys.newSigningPair(), hex = (p) => p.publicKey.toString('hex');
  const store = { digest: () => ({ n1: 'x' }), synced: () => null };
  const docs = { live: () => [['n1', { kind: 'text' }], ['b1', { kind: 'blob', hash: 'f'.repeat(64) }]] };
  const shared = { id: 'a'.repeat(32), store, docs, device: me, peers: new Set([{ authed: true, device: hex(peerKey) }]), on() {}, receipts: { latest: new Map(), timer: null } };
  const mine = receipts.state(shared);
  const receipt = (coverage) => ({ v: 1, vault: shared.id, device: hex(peerKey), epoch: 0, authority: 'a'.repeat(64), frontier: mine.frontier, manifest: mine.manifest, coverage, at: 1, sig: 'x' });
  shared.receipts.latest.set(hex(peerKey), { receipt: receipt({ notes: [1, 1], blobs: [0, 1] }), seenAt: 1, matched: true });
  assert.equal(receipts.replica(shared, hex(peerKey)).state, 'verified');
  shared.receipts.latest.set(hex(peerKey), { receipt: receipt({ notes: [1, 1], blobs: [1, 1] }), seenAt: 2, matched: true });
  assert.equal(receipts.replica(shared, hex(peerKey)).state, 'complete');
  shared.receipts.latest.set(hex(peerKey), { receipt: { ...receipt({ notes: [1, 1], blobs: [1, 1] }), frontier: 'd'.repeat(64) }, seenAt: 3, matched: false });
  assert.equal(receipts.replica(shared, hex(peerKey)).state, 'syncing');
  shared.peers.clear();
  assert.deepEqual(receipts.replica(shared, hex(peerKey)), { state: 'offline', at: 1, matched: false, complete: false });
});
