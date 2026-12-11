'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const { duplexPair } = require('node:stream');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { admitByAdmin, admitWithTicket, newTicket, checkCredential } = require('../src/main/collab/admission');
const { signState, verifyState, stateHash } = require('../src/main/collab/signedState');
const { Peer } = require('../src/main/collab/peer');
const { encode } = require('../src/main/collab/wire');

const noteId = 'ab'.repeat(16);
async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for permission peer');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function room(t, { readOnly = false, authenticationLimit = 64 } = {}) {
  const admin = keys.newSigningPair(), vaultId = keys.vaultIdFor(admin.publicKey), key = keys.newVaultKey();
  const packet = { readOnly }, policyHash = stateHash(Buffer.from(JSON.stringify(packet)));
  const nodes = [];
  function member({ creator = nodes.length === 0 } = {}) {
    const device = keys.newSigningPair();
    const credential = creator ? admitByAdmin(vaultId, admin.secretKey, device.publicKey)
      : admitWithTicket(vaultId, newTicket(vaultId, admin.secretKey), device);
    const node = Object.assign(new EventEmitter(), { id: vaultId, key, epoch: 0, device, credential,
      peers: new Set(), states: new Map(), adminPublicKey: admin.publicKey, authMs: 1000 });
    const index = new Y.Doc(), note = new Y.Doc();
    node.docs = { index, files: index.getMap('files'), text: async () => note, entry: id => index.getMap('files').get(id) };
    node.permissions = { ready: true, hash: policyHash, packet: () => packet };
    node.signState = (doc, payload, snapshot = false) => signState({ vaultId, policyHash: node.permissions.hash,
      docId: doc, snapshot, device, credential }, payload);
    node.admit = (deviceKey, cred) => checkCredential(cred, { vaultId, adminPublicKey: admin.publicKey, device: deviceKey });
    node.remember = () => {};
    node.canAuthenticate = () => [...node.peers].filter(peer => peer.authed).length < authenticationLimit;
    node.roomFor = () => true;
    node.onPolicy = async (header, payload) => {
      if (header.hash !== node.permissions.hash || payload.toString() !== JSON.stringify(packet)) throw new Error('Unknown test policy');
    };
    node.digest = () => ({ index: stateHash(Y.encodeStateVector(index)), [noteId]: stateHash(Y.encodeStateVector(note)) });
    node.exportStates = async doc => node.states.get(doc) || [];
    node.applyState = async (header, payload, peer) => {
      verifyState(header, payload, { vaultId, policyHash: node.permissions.hash, adminPublicKey: admin.publicKey,
        canWrite: (_doc, author) => !readOnly || node.admit(Buffer.from(author, 'hex'), header.cred)?.creator });
      Y.applyUpdate(header.doc === 'index' ? index : note, payload, { peer, header });
    };
    node.applyAwareness = () => {};
    for (const [docId, doc] of [['index', index], [noteId, note]]) doc.on('update', (payload, origin) => {
      const header = origin?.header || node.signState(docId, payload);
      const records = node.states.get(docId) || [];
      if (!records.some(record => record.header.sig === header.sig)) records.push({ header, payload: Buffer.from(payload) });
      node.states.set(docId, records);
      for (const peer of node.peers) if (peer !== origin?.peer) peer.queueUpdate(docId, payload, header);
    });
    node.attach = (conn, remoteKey, handshakeHash) => {
      const peer = new Peer({ conn, shared: node, remoteKey, handshakeHash });
      node.peers.add(peer); peer.on('close', () => node.peers.delete(peer)); return peer.start();
    };
    node.seed = text => { index.getMap('files').set(noteId, { path: 'Note.md', kind: 'text' }); note.getText('body').insert(0, text); };
    node.note = note; nodes.push(node); return node;
  }
  const connect = (a, b) => {
    const [x, y] = duplexPair(), handshake = crypto.randomBytes(64);
    return { pa: a.attach(x, b.device.publicKey, handshake), pb: b.attach(y, a.device.publicKey, handshake), towardA: y };
  };
  t.after(() => { for (const node of nodes) { for (const peer of node.peers) peer.close(); node.docs.index.destroy(); node.note.destroy(); } });
  return { member, connect, admin, key, vaultId, policyHash };
}

test('read-only couriers relay original creator evidence for catch-up and live updates', async t => {
  const r = room(t, { readOnly: true }), a = r.member(), b = r.member(), c = r.member();
  a.seed('trusted'); r.connect(a, b);
  await until(() => b.note.getText('body').toString() === 'trusted');
  r.connect(b, c);
  await until(() => c.note.getText('body').toString() === 'trusted');
  a.note.getText('body').insert(7, ' and live');
  await until(() => c.note.getText('body').toString() === 'trusted and live');
  assert.ok(c.states.get(noteId).every(record => record.header.author === a.device.publicKey.toString('hex')));
});

test('a read-only member cannot sign and send a synthesized full-state replacement', async t => {
  const r = room(t, { readOnly: true }), a = r.member(), b = r.member(); a.seed('trusted');
  const link = r.connect(a, b); await until(() => b.note.getText('body').toString() === 'trusted');
  const malicious = new Y.Doc(); malicious.getText('body').insert(0, 'malicious');
  const payload = Buffer.from(Y.encodeStateAsUpdate(malicious));
  link.towardA.write(encode('SYNC2', { doc: noteId, state: b.signState(noteId, payload, true) }, payload));
  await until(() => link.pa.closed); assert.equal(a.note.getText('body').toString(), 'trusted'); malicious.destroy();
});

test('forged authors close the connection while stale policy snapshots are discarded before mutation', async t => {
  const r = room(t), a = r.member(), b = r.member(); a.seed('trusted');
  let link = r.connect(a, b); await until(() => b.note.getText('body').toString() === 'trusted');
  const payload = Buffer.from(Y.encodeStateAsUpdate(b.note));
  const forged = { ...b.signState(noteId, payload), author: a.device.publicKey.toString('hex') };
  link.towardA.write(encode('UPDATE', { state: forged }, payload)); await until(() => link.pa.closed);
  link = r.connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready);
  const stale = signState({ vaultId: r.vaultId, policyHash: 'ff'.repeat(32), docId: noteId,
    snapshot: true, device: b.device, credential: b.credential }, payload);
  link.towardA.write(encode('SYNC2', { doc: noteId, state: stale }, payload));
  await new Promise(resolve => setTimeout(resolve, 30)); await link.pa.chain;
  assert.equal(link.pa.closed, false);
  assert.equal(a.note.getText('body').toString(), 'trusted');
  b.note.getText('body').insert(7, ' current');
  await until(() => a.note.getText('body').toString() === 'trusted current');
});

test('old clients and concurrently finishing excess handshakes cannot enter content exchange', async t => {
  const r = room(t, { authenticationLimit: 1 }), a = r.member(), b = r.member(), c = r.member();
  const [x, y] = duplexPair(), handshake = crypto.randomBytes(64); y.on('data', () => {});
  const old = a.attach(x, b.device.publicKey, handshake);
  y.write(encode('AUTH', { v: 2, epoch: 0, cred: b.credential,
    proof: keys.proofFor(r.key, handshake, b.device.publicKey).toString('hex') }));
  await until(() => old.closed); assert.equal(old.authed, false);
  const first = r.connect(a, b), second = r.connect(a, c);
  await until(() => first.pa.authed && second.pa.closed);
  assert.equal([...a.peers].filter(peer => peer.authed).length, 1);
});

test('policy pauses discard queued signed content, resume on the same connection, and reject unsigned content', async t => {
  const r = room(t), a = r.member(), b = r.member(); a.seed('trusted');
  const link = r.connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready);
  const attacker = new Y.Doc(); attacker.getText('body').insert(0, 'queued destruction');
  const payload = Buffer.from(Y.encodeStateAsUpdate(attacker)); attacker.destroy();
  a.permissions.ready = false; link.pa.sendPolicy();
  link.towardA.write(encode('UPDATE', { state: b.signState(noteId, payload) }, payload));
  await new Promise(resolve => setTimeout(resolve, 30)); await link.pa.chain;
  assert.equal(link.pa.closed, false); assert.equal(a.note.getText('body').toString(), 'trusted');
  a.permissions.ready = true; link.pa.sendPolicy();
  await until(() => link.pa.policy.ready && link.pb.policy.ready);
  b.note.getText('body').insert(7, ' resumed');
  await until(() => a.note.getText('body').toString() === 'trusted resumed');
  link.towardA.write(encode('UPDATE', { doc: noteId }, payload));
  await until(() => link.pa.closed);
  assert.equal(a.note.getText('body').toString(), 'trusted resumed');
});

test('an admitted older path-policy client is refused explicitly before content exchange', async t => {
  const r = room(t), a = r.member(), b = r.member(), [x, y] = duplexPair(), handshake = crypto.randomBytes(64);
  y.on('data', () => {});
  const peer = a.attach(x, b.device.publicKey, handshake); let reason = '';
  peer.on('close', value => { reason = value; });
  y.write(encode('AUTH', { v: 4, workflows: 1, curricula: 1, groupHomes: 1, epoch: 0, cred: b.credential,
    proof: keys.proofFor(r.key, handshake, b.device.publicKey).toString('hex') }));
  await until(() => peer.closed); assert.equal(peer.authed, false); assert.equal(peer.upgradeNeeded, true);
  assert.match(reason, /Update Integra.*portable shared filenames/);
});

test('a protocol 3 client is refused with the upgrade message before any vault data is sent', async t => {
  const r = room(t), a = r.member(), b = r.member(), [x, y] = duplexPair(), handshake = crypto.randomBytes(64);
  let sent = ''; y.on('data', chunk => { sent += chunk.toString('latin1'); });
  const peer = a.attach(x, b.device.publicKey, handshake); let reason = '';
  peer.on('close', value => { reason = value; });
  y.write(encode('AUTH', { v: 3, paths: 2, workflows: 1, curricula: 1, groupHomes: 1, dms: 1, areas: 1, scopes: 1, epoch: 0, cred: b.credential,
    proof: keys.proofFor(r.key, handshake, b.device.publicKey).toString('hex') }));
  await until(() => peer.closed); assert.equal(peer.authed, false); assert.equal(peer.upgradeNeeded, true);
  assert.match(reason, /Update Integra on every member device/);
  assert.doesNotMatch(sent, /UPDATE|DIGEST/);
});

test('two protocol 4 peers authenticate and sync', async t => {
  const r = room(t), a = r.member(), b = r.member(); a.seed('four');
  const link = r.connect(a, b);
  await until(() => link.pa.authed && link.pb.authed && b.note.getText('body').toString() === 'four');
});
