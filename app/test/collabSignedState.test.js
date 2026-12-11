'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const keys = require('../src/main/collab/keys');
const { admitByAdmin, admitWithTicket, newTicket } = require('../src/main/collab/admission');
const { signState, verifyState, verifyAuthor, stateHash } = require('../src/main/collab/signedState');
const { StateEvidence } = require('../src/main/collab/evidence');
const { PeerStates } = require('../src/main/collab/peerStates');
const { PeerPolicy } = require('../src/main/collab/peerPolicy');
const { MAX_PACKET } = require('../src/main/collab/permissions');
const { assertPrivate } = require('./privateFixture');

function fixture() {
  const admin = keys.newSigningPair(), device = keys.newSigningPair();
  const vaultId = keys.vaultIdFor(admin.publicKey), policyHash = 'ab'.repeat(32);
  const credential = admitWithTicket(vaultId, newTicket(vaultId, admin.secretKey), device);
  const options = { vaultId, policyHash, docId: 'index', device, credential };
  const verifyOptions = { vaultId, policyHash, adminPublicKey: admin.publicKey, canWrite: () => true };
  const bytes = Buffer.from('original immutable signed update');
  return { admin, device, options, verifyOptions, bytes, header: signState(options, bytes) };
}

test('original-author signatures survive relaying but bind every authorization field', () => {
  const r = fixture(), original = JSON.parse(JSON.stringify(r.header));
  assert.equal(verifyState(original, r.bytes, r.verifyOptions).author, r.device.publicKey.toString('hex'));
  assert.throws(() => verifyState(original, Buffer.from('altered update'), r.verifyOptions));
  for (const [field, value] of [['snapshot', true], ['author', keys.newSigningPair().publicKey.toString('hex')], ['doc', 'ab'.repeat(16)]]) {
    assert.throws(() => verifyState({ ...original, [field]: value }, r.bytes, r.verifyOptions));
  }
  assert.throws(() => verifyState(original, r.bytes, { ...r.verifyOptions, policyHash: 'cd'.repeat(32) }), /policy/);
  assert.throws(() => verifyState({ ...original, extra: true }, r.bytes, r.verifyOptions));
});

test('an admitted read-only author cannot launder a whole state through its own signature', () => {
  const r = fixture(), snapshot = signState({ ...r.options, snapshot: true }, r.bytes);
  assert.throws(() => verifyState(snapshot, r.bytes, { ...r.verifyOptions, canWrite: () => false }), /cannot change/);
  assert.throws(() => verifyState(r.header, r.bytes, { ...r.verifyOptions, admit: () => ({ revoked: true }) }), /active member/);
  const outsider = keys.newSigningPair();
  const forged = signState({ ...r.options, device: outsider }, r.bytes);
  assert.throws(() => verifyState(forged, r.bytes, r.verifyOptions), /active member/);
});

test('creator checkpoint signatures are distinct from invited authors', () => {
  const r = fixture();
  const credential = admitByAdmin(r.options.vaultId, r.admin.secretKey, r.device.publicKey);
  const header = signState({ ...r.options, credential, snapshot: true }, r.bytes);
  const verified = verifyState(header, r.bytes, r.verifyOptions);
  assert.equal(verified.snapshot, true); assert.equal(verified.admitted.creator, true);
  assert.throws(() => verifyState({ ...header, cred: r.header.cred }, r.bytes, r.verifyOptions), /signature/);
});

test('signed evidence persists original bytes and rejects overflow without forgetting accepted data', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-signed-evidence-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const r = fixture(), evidence = await new StateEvidence(dir, { maxEntries: 1 }).open();
  assert.equal(await evidence.remember(r.header, r.bytes), true);
  assert.equal(await evidence.remember(r.header, r.bytes), false);
  const secondBytes = Buffer.from('second update'), second = signState(r.options, secondBytes);
  await assert.rejects(evidence.remember(second, secondBytes), /limit/);
  assert.deepEqual(evidence.records('index', r.options.policyHash), [{ header: r.header, payload: r.bytes }]);
  const changed = evidence.records('index'); changed[0].header.doc = 'corrupted'; changed[0].payload.fill(0);
  await evidence.close();
  const restored = await new StateEvidence(dir, { maxEntries: 1 }).open();
  assert.deepEqual(restored.records('index'), [{ header: r.header, payload: r.bytes }]);
  await assertPrivate(path.join(dir, 'index.json'));
  await restored.replace('index', r.options.policyHash, [{ header: second, payload: secondBytes }]);
  assert.deepEqual(restored.records('index'), [{ header: second, payload: secondBytes }]);
});

test('large signed checkpoints are chunked without re-signing and verified before application', async () => {
  const r = fixture(), payload = Buffer.alloc(8 * 1024 * 1024 + 7, 42);
  const header = signState({ ...r.options, snapshot: true }, payload);
  const frames = [], peer = { policy: { ready: true }, shared: { permissions: { hash: r.options.policyHash },
    verifyStateHeader: state => verifyAuthor(state, r.verifyOptions) } };
  new PeerStates(peer, (type, frame, bytes) => frames.push({ type, frame, bytes }), () => {}).publish('SYNC2', header, payload);
  assert.equal(frames.length, 9); assert.ok(frames.every(frame => frame.type === 'STATE_PART' && frame.frame.state.sig === header.sig));
  let applied = null;
  const receiver = new PeerStates(peer, () => {}, async (state, bytes) => {
    verifyState(state, bytes, r.verifyOptions); applied = bytes;
  });
  for (const frame of frames) await receiver.part(frame.frame, frame.bytes);
  assert.ok(applied.equals(payload)); assert.equal(receiver.incoming, null);
  await receiver.part(frames[0].frame, frames[0].bytes);
  peer.shared.permissions.hash = 'ef'.repeat(32); receiver.policyChanged(); assert.equal(receiver.incoming, null);
  await assert.rejects(receiver.part(frames[1].frame, frames[1].bytes), /policy/);
});

test('individual policy baselines are fetched sequentially and hash-checked', async () => {
  const first = Buffer.from('index baseline'), second = Buffer.from('note baseline'), sent = [], received = [];
  const peer = { authed: true, closed: false, indexSynced: false, deferred: new Set(), full: new Set(), emit: () => {},
    shared: { permissions: { ready: false, hash: 'ab'.repeat(32), packet: () => null },
      acceptBase: async (hash, bytes) => received.push([hash, bytes]) } };
  const policy = new PeerPolicy(peer, (type, header) => sent.push([type, header]));
  policy.request(stateHash(first)); policy.request(stateHash(second)); policy.request(stateHash(second));
  assert.equal(sent.length, 1);
  // Asked again while waiting: the member may have dropped the first ask while behind on the policy.
  policy.request(stateHash(first));
  assert.deepEqual(sent.map(([type, header]) => [type, header.hash]), [['BASE_WANT', stateHash(first)], ['BASE_WANT', stateHash(first)]]);
  await policy.part({ hash: stateHash(first), offset: 0, total: first.length }, first);
  assert.equal(policy.want, stateHash(second));
  await policy.part({ hash: stateHash(second), offset: 0, total: second.length }, second);
  assert.deepEqual(received, [[stateHash(first), first], [stateHash(second), second]]); assert.equal(policy.want, null);
  await assert.rejects(policy.part({ hash: stateHash(first), offset: 0, total: first.length }, first), /Unrequested/);
});

test('a courier serves previously unavailable baselines after another member supplies them', async () => {
  const bytes = Buffer.from('creator checkpoint'), hash = stateHash(bytes), sent = [];
  let cached = null;
  const peer = { closed: false, shared: { permissions: { allowedBase: candidate => candidate === hash }, exportBase: async () => cached } };
  const policy = new PeerPolicy(peer, (type, header, payload) => sent.push({ type, header, payload }));
  // Nothing is served before another member supplies it — and the refusal is said out loud, so a
  // member can tell "no one holds this" from "no answer yet" instead of waiting forever.
  await policy.provide({ hash });
  assert.deepEqual(sent.map((frame) => frame.type), ['BASE_NONE']);
  assert.deepEqual(sent[0].header, { hash });
  assert.ok(policy.deferred.has(hash));
  cached = bytes; await policy.available(hash);
  const parts = () => sent.filter((frame) => frame.type === 'BASE_PART');
  assert.equal(parts().length, 1); assert.ok(parts()[0].payload.equals(bytes));
  await policy.available(hash); assert.equal(parts().length, 1);
});

test('concurrent baseline availability notifications and requests send one immutable response', async () => {
  const bytes = Buffer.from('creator checkpoint'), hash = stateHash(bytes), sent = [];
  let cached = null, release;
  const read = new Promise(resolve => { release = resolve; });
  const peer = { closed: false, shared: { permissions: { allowedBase: candidate => candidate === hash },
    exportBase: async () => { if (!cached) return null; await read; return cached; } } };
  const policy = new PeerPolicy(peer, (type, header, payload) => sent.push({ type, header, payload }));
  await policy.provide({ hash }); assert.ok(policy.deferred.has(hash));
  cached = bytes;
  const first = policy.available(hash), second = policy.available(), third = policy.provide({ hash });
  release(); await Promise.all([first, second, third]);
  const parts = sent.filter((frame) => frame.type === 'BASE_PART');
  assert.equal(parts.length, 1); assert.ok(parts[0].payload.equals(bytes));
  assert.equal(policy.deferred.has(hash), false);
});

test('permission batches are accepted once complete and reject reordered, oversized, and interrupted fragments', async () => {
  const accepted = [], oldHash = 'ab'.repeat(32), hash = 'cd'.repeat(32);
  const peer = { authed: false, closed: false, shared: {
    permissions: { hash: oldHash, ready: false, packet: () => null },
    onPolicy: async (header, payloads) => accepted.push({ header, payloads }),
  } };
  const policy = new PeerPolicy(peer, () => {}); policy.remote = oldHash;
  const header = { hash, ready: true, parts: 2, index: 0 }, first = Buffer.from('first signed head'), second = Buffer.from('conflicting signed head');
  await policy.receive(header, first);
  assert.equal(accepted.length, 0); assert.equal(policy.remote, oldHash, 'partial batches do not change readiness');
  await policy.receive({ ...header, index: 1 }, second);
  assert.equal(accepted.length, 1); assert.deepEqual(accepted[0].payloads, [first, second]);
  assert.equal(policy.remote, hash); assert.equal(policy.policyIncoming, null);
  await assert.rejects(policy.receive({ ...header, index: 1 }, second), /out of order/);
  await assert.rejects(policy.receive({ ...header, parts: 17 }, first), /batch/);
  await assert.rejects(policy.receive({ ...header, parts: null, index: null }, first), /batch/);
  await assert.rejects(policy.receive(header, Buffer.alloc(MAX_PACKET + 1)), /batch/);
  await policy.receive(header, first);
  await assert.rejects(policy.receive({ hash, ready: true }, second), /interrupted/);
  policy.close(); assert.equal(policy.policyIncoming, null);
});

test('incomplete permission batches expire, while completion and close cancel their deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const header = { hash: 'ab'.repeat(32), ready: true, parts: 2, index: 0 }, payload = Buffer.from('signed head');
  function receiver() {
    const peer = { authed: false, closed: false, shared: {
      permissions: { hash: header.hash, ready: false, packet: () => null }, onPolicy: async () => {},
    } };
    const policy = new PeerPolicy(peer, () => {});
    peer.close = reason => { peer.closed = true; peer.reason = reason; policy.close(); };
    return { peer, policy };
  }
  const incomplete = receiver(); await incomplete.policy.receive(header, payload);
  t.mock.timers.tick(29999); assert.equal(incomplete.peer.closed, false);
  t.mock.timers.tick(1);
  assert.equal(incomplete.peer.closed, true); assert.match(incomplete.peer.reason, /did not finish/);
  assert.equal(incomplete.policy.policyIncoming, null); assert.equal(incomplete.policy.policyTimer, null);
  const complete = receiver(); await complete.policy.receive(header, payload);
  await complete.policy.receive({ ...header, index: 1 }, payload);
  t.mock.timers.tick(30000); assert.equal(complete.peer.closed, false); assert.equal(complete.policy.policyTimer, null);
  const closed = receiver(); await closed.policy.receive(header, payload); closed.policy.close();
  t.mock.timers.tick(30000); assert.equal(closed.peer.closed, false); assert.equal(closed.policy.policyIncoming, null);
});
