'use strict';
/*
 * Signed per-author sequence numbers and the vectors made of them (collab/seqVector.js, signedState.js version 2): what a
 * relay that cannot open the seal uses to know what another device lacks, and to drop what a snapshot stands in for.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const keys = require('../src/main/collab/keys');
const { signState, verifyAuthor, validHeader } = require('../src/main/collab/signedState');
const sv = require('../src/main/collab/seqVector');
const { StateEvidence } = require('../src/main/collab/evidence');
const admission = require('../src/main/collab/admission');

const ann = keys.newSigningPair(), ben = keys.newSigningPair();
const A = ann.publicKey.toString('hex'), B = ben.publicKey.toString('hex');
const VAULT = 'a1'.repeat(16), POLICY = 'b2'.repeat(32), DOC = 'c3'.repeat(16);
const credential = { ticket: 'd4'.repeat(16), sig: 'e5'.repeat(64) };
const mk = (device, bytes, extra = {}) => {
  const header = signState({ vaultId: VAULT, policyHash: POLICY, docId: DOC, device, credential, ...extra }, Buffer.from(bytes));
  return { header, payload: Buffer.from(bytes) };
};

test('a version-2 state signs its place in the author’s run, and a changed place breaks the signature', () => {
  const r = mk(ann, 'one', { seq: 3, covers: {} });
  assert.equal(r.header.v, 2);
  validHeader(r.header);
  const options = { vaultId: VAULT, policyHash: POLICY, adminPublicKey: null, admit: () => ({}), canWrite: () => true };
  assert.equal(verifyAuthor(r.header, options).author, A);
  assert.throws(() => verifyAuthor({ ...r.header, seq: 4 }, options), /signature is invalid/);
  const snap = mk(ann, 'all', { seq: 4, covers: { [A]: 4, [B]: 7 }, snapshot: true });
  verifyAuthor(snap.header, options);
  assert.throws(() => verifyAuthor({ ...snap.header, covers: { [A]: 4, [B]: 2 } }, options), /signature is invalid/);
  // Only a snapshot says what it covers, and a version-1 header carries neither.
  assert.throws(() => validHeader({ ...r.header, covers: { [B]: 1 } }), /Invalid signed shared state/);
  assert.throws(() => validHeader({ ...r.header, seq: 0 }), /Invalid signed shared state/);
  assert.throws(() => validHeader({ ...r.header, v: 3 }), /Invalid signed shared state/);
  const old = mk(ann, 'old');
  assert.equal(old.header.v, 1);
  assert.equal(Object.hasOwn(old.header, 'seq'), false);
  assert.throws(() => validHeader({ ...old.header, seq: 1 }), /Invalid signed shared state/);
});

test('a vector is the highest seq held without a gap, from the snapshots’ base on', () => {
  const run = (device, seqs) => seqs.map((seq) => mk(device, `u${seq}`, { seq, covers: {} }));
  assert.deepEqual(sv.vectorOf([...run(ann, [1, 2, 3]), ...run(ben, [1, 2])]), { [A]: 3, [B]: 2 });
  assert.deepEqual(sv.vectorOf(run(ann, [1, 2, 4, 5])), { [A]: 2 }, 'a gap holds the mark back, so the missing one is asked for again');
  const snap = mk(ben, 'state', { seq: 9, covers: { [A]: 6, [B]: 9 }, snapshot: true });
  assert.deepEqual(sv.vectorOf([snap, ...run(ann, [7, 8])]), { [A]: 8, [B]: 9 });
  assert.deepEqual(sv.vectorOf([mk(ann, 'plain')]), {}, 'version-1 states carry no seq');
});

test('what a device lacks: states past its vector, and every version-1 state', () => {
  const records = [mk(ann, 'v1'), mk(ann, 'a1', { seq: 1, covers: {} }), mk(ann, 'a2', { seq: 2, covers: {} }), mk(ben, 'b1', { seq: 1, covers: {} })];
  const lacks = (vector) => sv.missingFrom(records, vector).map((r) => r.payload.toString());
  assert.deepEqual(lacks({}), ['v1', 'a1', 'a2', 'b1']);
  assert.deepEqual(lacks({ [A]: 1, [B]: 1 }), ['v1', 'a2']);
  assert.deepEqual(lacks({ [A]: 2, [B]: 1 }), ['v1']);
  assert.equal(sv.readVector({ [A]: 0 }), null);
  assert.equal(sv.readVector({ nope: 1 }), null);
  assert.equal(sv.readVector([]), null);
  assert.deepEqual(sv.readVector({ [A]: 5 }), { [A]: 5 });
  assert.equal(sv.lastOf([...records, mk(ben, 's', { seq: 8, covers: { [A]: 12, [B]: 8 }, snapshot: true })], A), 12, 'a counter that restarted continues past what others cover');
});

test('a relay drops the states a snapshot stands in for, and keeps the rest', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-seq-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const evidence = await new StateEvidence(dir).open();
  const old = mk(ann, 'v1');
  for (const r of [old, mk(ann, 'a1', { seq: 1, covers: {} }), mk(ann, 'a2', { seq: 2, covers: {} }), mk(ben, 'b1', { seq: 1, covers: {} }), mk(ann, 'a3', { seq: 3, covers: {} })]) await evidence.remember(r.header, r.payload);
  const snap = mk(ben, 'state', { seq: 2, covers: { [A]: 2, [B]: 2 }, snapshot: true });
  await evidence.remember(snap.header, snap.payload);
  assert.deepEqual(evidence.records(DOC).map((r) => r.payload.toString()).sort(), ['a3', 'state', 'v1'], 'covered states go; newer ones and version-1 history stay');
  assert.deepEqual(sv.vectorOf(evidence.records(DOC)), { [A]: 3, [B]: 2 });
  await evidence.close();
  const again = await new StateEvidence(dir).open();
  assert.equal(again.records(DOC).length, 3, 'what remains is what was saved');
});
