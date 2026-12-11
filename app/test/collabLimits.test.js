'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { duplexPair } = require('node:stream');
const EventEmitter = require('node:events');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { SharedVault } = require('../src/main/collab/shared');
const { Peer } = require('../src/main/collab/peer');
const { encode } = require('../src/main/collab/wire');
const { admitByAdmin, admitWithTicket, newTicket } = require('../src/main/collab/admission');
const { signState, verifyState } = require('../src/main/collab/signedState');

async function receiver(t, docLimit = 1024) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-limit-'));
  const store = await new DocStore(dir, { docLimit }).open();
  const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
  const admin = keys.newSigningPair(), id = keys.vaultIdFor(admin.publicKey), device = keys.newSigningPair(), policyHash = 'cd'.repeat(32);
  const shared = Object.assign(new EventEmitter(), { store, docs, id, device, key: keys.newVaultKey(), epoch: 0,
    credential: admitByAdmin(id, admin.secretKey, device.publicKey), permissions: { ready: true, hash: policyHash } });
  shared.roomFor = SharedVault.prototype.roomFor.bind(shared);
  shared.applyState = async (header, update, peer) => {
    verifyState(header, update, { vaultId: id, policyHash, adminPublicKey: admin.publicKey, canWrite: () => true });
    Y.applyUpdate(header.doc === 'index' ? docs.index : await docs.text(header.doc), update, peer);
  };
  const problems = []; shared.on('problem', error => problems.push(error)); docs.on('error', error => problems.push(error));
  const peers = [];
  const sender = () => {
    const [incoming, outgoing] = duplexPair(); outgoing.on('data', () => {});
    const senderDevice = keys.newSigningPair(), credential = admitWithTicket(id, newTicket(id, admin.secretKey), senderDevice);
    const peer = new Peer({ conn: incoming, shared, remoteKey: senderDevice.publicKey, handshakeHash: Buffer.alloc(64) });
    peer.authed = true; peer.policy.remote = policyHash; peer.start(); peers.push(peer);
    const send = async (update, doc = 'index') => {
      const state = signState({ vaultId: id, policyHash, docId: doc, device: senderDevice, credential }, update);
      outgoing.write(encode('UPDATE', { state }, update));
      await new Promise(resolve => setImmediate(resolve)); await peer.chain;
    };
    return { peer, send };
  };
  t.after(async () => { for (const peer of peers) peer.close(); await docs.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { docs, store, sender, problems, docLimit };
}

test('out-of-order dependent updates count pending state toward the document cap', async t => {
  const r = await receiver(t), { send, peer } = r.sender(), source = new Y.Doc();
  const updates = []; source.on('update', update => updates.push(update));
  source.getText('attack').insert(0, 'x');
  for (let n = 0; n < 6; n++) source.getText('attack').insert(source.getText('attack').length, 'y'.repeat(600));
  for (const update of updates.slice(1)) await send(update);
  const size = Y.encodeStateAsUpdate(r.docs.index).length;
  assert.ok(size <= r.docLimit, `pending state ${size} exceeds ${r.docLimit}`);
  assert.ok(r.problems.length); assert.ok(peer.full.has('index')); assert.equal(peer.closed, false);
  // Another connection may supply the prerequisite; admitted pending state still fits.
  await r.sender().send(updates[0]);
  assert.ok(Y.encodeStateAsUpdate(r.docs.index).length <= r.docLimit);
  source.destroy();
});

test('concurrent peers cannot both spend the same remaining document capacity', async t => {
  const r = await receiver(t), a = new Y.Doc(), b = new Y.Doc();
  a.getText('attack').insert(0, 'a'.repeat(600)); b.getText('attack').insert(0, 'b'.repeat(600));
  await Promise.all([r.sender().send(Y.encodeStateAsUpdate(a)), r.sender().send(Y.encodeStateAsUpdate(b))]);
  assert.ok(Y.encodeStateAsUpdate(r.docs.index).length <= r.docLimit);
  assert.equal(r.docs.index.getText('attack').length, 600); assert.equal(r.problems.length, 1);
  a.destroy(); b.destroy();
});

test('overlapping sync and whole-note rewrites measure the resulting state, not duplicate history', async t => {
  const r = await receiver(t), { send, peer } = r.sender(), source = new Y.Doc();
  source.getText('attack').insert(0, 'x'.repeat(600));
  const initial = Y.encodeStateAsUpdate(source);
  await send(initial); await send(initial);
  source.transact(() => { const text = source.getText('attack'); text.delete(0, text.length); text.insert(0, 'y'.repeat(600)); });
  await send(Y.encodeStateAsUpdate(source));
  assert.equal(r.docs.index.getText('attack').toString(), 'y'.repeat(600));
  assert.equal(peer.full.has('index'), false); assert.equal(r.problems.length, 0);
  source.destroy();
});

test('pending deletion sets are included when deciding whether a new update fits', async t => {
  const r = await receiver(t), { send } = r.sender(), source = new Y.Doc(), updates = [];
  source.on('update', update => updates.push(update));
  source.getText('attack').insert(0, 'x'.repeat(900)); source.getText('attack').delete(0, 900);
  await send(updates[1]);
  assert.ok(r.docs.index.store.pendingDs);
  await send(updates[0]);
  assert.equal(r.docs.index.getText('attack').length, 0);
  assert.ok(Y.encodeStateAsUpdate(r.docs.index).length <= r.docLimit);
  source.destroy();
});
