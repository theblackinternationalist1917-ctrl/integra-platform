'use strict';
/*
 * Continuity after a verified break: what counts as evidence, what a continuation record
 * binds, how a chosen copy is adopted inside the existing vault, and how the branch it
 * retires is refused when a member on it comes back.
 *
 * The healthy cases come first, on purpose: the creator being away, a member being offline
 * and a link dropping are all ordinary, and must never open a recovery.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const keys = require('../src/main/collab/keys');
const continuity = require('../src/main/collab/discontinuity');
const { until, room, connect } = require('./collabRoom');

/**
 * How long a recovery step is given. Choosing and adopting a continuation runs a full activation
 * on every replica — fetching the chosen checkpoints, materialising the folder, restarting the
 * bridge — several times over for a three-member group, so it is far heavier than ordinary sync.
 */
const RECOVERY_MS = 90000;

const textOf = async (m, rel) => {
  const id = m.docs.live().find(([, e]) => e.path === rel)?.[0];
  return id ? (await m.docs.text(id)).getText('body').toString() : null;
};

/** Designate the second member an administrator, so two members can each change permissions. */
async function shareAdministration(a, b) {
  const device = b.device.publicKey.toString('hex');
  await a.changePermissions({ admins: [device] });
  await until(() => b.permissions.ready && a.permissions.ready);
  await until(() => b.permissions.isAdmin() && a.permissions.ready && b.permissions.ready
    && a.permissions.hash === b.permissions.hash, 30000);
}

test('a creator who is merely away is not a discontinuity', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan\n' });
  const b = await r.member('bob', {}, { creator: false });
  const link = connect(a, b);
  await until(() => b.permissions.ready);
  assert.equal(b.continuity().kind, 'ok');

  // The creator's laptop closes. Bob carries on. Nothing here is evidence of a break.
  link.close();
  await a.close();
  r.members.splice(r.members.indexOf(a), 1);
  await b.write('Plan.md', 'plan\nmore\n');
  const state = b.continuity();
  assert.equal(state.verified, false, 'a creator who is away is not a verdict');
  assert.equal(state.kind, 'ok', 'Bob goes on working in the vault exactly as before');
});

test('a quiet or slow peer is not evidence that a checkpoint is missing', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan\n' });
  const b = await r.member('bob', {}, { creator: false });
  connect(a, b);
  await until(() => b.permissions.ready);

  // Bob knows Alice's policy but has heard nothing about any checkpoint: repair is still running.
  const cut = b.permissions.cut;
  b.permissions.ready = false; // as it is while activation waits
  b.reunionReports.set(a.device.publicKey.toString('hex'), { policy: b.permissions.hash, cut, lacks: [] });
  assert.equal(b.continuity().verified, false);
  assert.equal(b.continuity().kind, 'waiting');

  // Now she says, explicitly, that she does not hold the checkpoint Bob's policy continues from.
  b.runtime.waiters.set(cut.index.hash, { resolve() {}, reject() {} });
  b.noteBaseMissing(cut.index.hash);
  b.reunionReports.set(a.device.publicKey.toString('hex'), { policy: b.permissions.hash, cut, lacks: [cut.index.hash] });
  const verdict = b.continuity();
  assert.equal(verdict.verified, true);
  assert.equal(verdict.kind, 'missing-baseline');
});

test('a continuation record binds this vault, this incident and this generation', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan\n' });
  await until(() => a.permissions.ready);
  const packet = a.permissions.packet();
  const incident = continuity.newIncidentId();
  const record = continuity.makeContinuation({ shared: a, incident, packet });

  const parsed = continuity.verifyContinuation(record, { shared: a });
  assert.equal(parsed.cont, 1);
  assert.equal(parsed.incident, incident);
  assert.equal(parsed.record.packet.heads.length, 1, 'one verified copy is chosen');

  // Tampered, forged, and from another vault: all refused before anything is adopted.
  const tampered = { ...record, cont: 7 };
  assert.throws(() => continuity.verifyContinuation(tampered, { shared: a }), /signature does not verify/);
  const wrongSigner = { ...record, sig: keys.sign(Buffer.from('something else'), keys.newSigningPair().secretKey).toString('hex') };
  assert.throws(() => continuity.verifyContinuation(wrongSigner, { shared: a }), /signature/);
  assert.throws(() => continuity.verifyContinuation({ ...record, vault: 'b'.repeat(32) }, { shared: a }), /another vault/);
  assert.throws(() => continuity.verifyContinuation({ ...record, incident: 'not-an-incident' }, { shared: a }), /incident/);

  // A member may not publish one: only the vault's creator holds the key that makes it verify.
  const b = await r.member('bob', {}, { creator: false });
  assert.throws(() => continuity.makeContinuation({ shared: b, incident, packet }), /only the vault’s creator/i);
});

test('two administrators fork the vault; the creator chooses a continuation; the group continues in place', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan one\n', 'Board notes.md': 'todo\n' });
  const b = await r.member('bob', {}, { creator: false });
  const c = await r.member('carol', {}, { creator: false });
  const ab = connect(a, b), ac = connect(a, c), bc = connect(b, c);
  await until(async () => (await b.read('Plan.md')) === 'plan one\n' && (await c.read('Plan.md')) === 'plan one\n');
  await shareAdministration(a, b);

  // Each side works on its own, and both administrators change permissions. Neither change
  // knows about the other: a verified fork, not a slow network.
  await until(() => c.permissions.ready && c.permissions.hash === a.permissions.hash);
  ab.close(); ac.close(); bc.close();
  // Drain frames already executing when the sockets close before creating independent branches.
  await Promise.all([ab.pa, ab.pb, ac.pa, ac.pb, bc.pa, bc.pb].map(peer => peer.chain));
  await until(() => a.peers.size === 0 && b.peers.size === 0 && c.peers.size === 0);
  await a.changePermissions({ readOnly: [] });
  await b.changePermissions({ memberPins: true });
  connect(a, b);
  await until(() => a.permissions.conflicted && b.permissions.conflicted, 30000);
  const verdict = a.continuity();
  assert.equal(verdict.kind, 'conflict');
  assert.equal(verdict.verified, true, 'two signed branches are evidence');
  assert.equal(a.permissions.ready, false, 'and publishing stops');

  // The incident, and what each replica held when the break was established.
  const incident = await continuity.openIncident(a, { kind: 'conflict', reasons: verdict.reasons, verified: true });
  const mine = await continuity.captureCandidate(a, incident.id, { reason: 'authority fork' });
  assert.equal(mine.notes, 2, 'the candidate records coverage, not a copy');
  await continuity.capturePeerCandidate(a, incident.id, { device: b.device.publicKey.toString('hex'), policy: b.permissions.hash, notes: 1, documents: 3 });

  // The creator picks one verified copy — not by timestamp, by identity — and publishes it.
  const chosen = a.permissions.heads.get([...a.permissions.heads.keys()].sort()[0]);
  const record = continuity.makeContinuation({
    shared: a, incident: incident.id, packet: { roles: a.permissions.roles, heads: [chosen] },
    retired: [...a.permissions.heads.keys()].filter((id) => id !== require('../src/main/collab/permissions').policyId(chosen)),
  });
  const adopted = await a.adoptContinuation(record);
  assert.equal(adopted.adopted, true);
  assert.equal(a.continuation, 1);
  assert.equal(a.permissions.heads.size, 1, 'one continuation, no conflict');
  await until(() => a.permissions.ready, 30000);
  assert.equal(a.continuity().kind, 'ok');

  // The other copy is not erased: it is written down as retired, and its notes are still there.
  const retiredFiles = await fs.readdir(path.join(r.base, 'alice-data', r.id, 'recovery', incident.id));
  assert.ok(retiredFiles.some((name) => /^retired-[0-9a-f]{64}\.json$/.test(name)), 'the retired branch is kept');
  assert.equal(await textOf(a, 'Plan.md'), 'plan one\n');
  assert.equal(await textOf(a, 'Board notes.md'), 'todo\n');

  // Adoption carries live connections across instead of closing them, so recovery never depends
  // on rediscovering a member. Bob's link to Alice was open when she adopted and must still be.
  const bHex = b.device.publicKey.toString('hex'), cHex = c.device.publicKey.toString('hex');
  await until(() => b.continuation === 1 && b.permissions.ready, RECOVERY_MS);
  assert.equal(b.permissions.heads.size, 1);
  assert.ok(a.online().includes(bHex), 'the link to B survived the switch — no rediscovery was needed');
  // Carol was not connected at the moment of adoption, so she is met once and adopts over that link.
  connect(a, c);
  await until(() => c.continuation === 1 && c.permissions.ready, RECOVERY_MS);
  assert.equal(c.permissions.heads.size, 1);
  assert.equal(await textOf(c, 'Board notes.md'), 'todo\n', 'notes survive the recovery');
  assert.ok(a.online().includes(cHex), 'the link to C is the one that carried the record');

  await a.write('Plan.md', 'plan one\ncontinued after recovery\n');
  await until(async () => (await b.read('Plan.md')) === 'plan one\ncontinued after recovery\n', RECOVERY_MS);
  await until(async () => (await c.read('Plan.md')) === 'plan one\ncontinued after recovery\n', RECOVERY_MS);
  assert.equal(a.permissions.hash, c.permissions.hash, 'one continuation everywhere');
});

test('a member on the retired branch is refused and adopts before it can publish', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan one\n' });
  const b = await r.member('bob', {}, { creator: false });
  const ab = connect(a, b);
  await until(async () => (await b.read('Plan.md')) === 'plan one\n');
  await shareAdministration(a, b);
  ab.close();
  await Promise.all([ab.pa.chain, ab.pb.chain]);
  await until(() => a.peers.size === 0 && b.peers.size === 0);
  await a.changePermissions({ readOnly: [] });
  await b.changePermissions({ memberPins: true });
  connect(a, b);
  await until(() => a.permissions.conflicted && b.permissions.conflicted, 30000);

  const chosen = a.permissions.heads.get([...a.permissions.heads.keys()].sort()[0]);
  const record = continuity.makeContinuation({ shared: a, incident: continuity.newIncidentId(), packet: { roles: a.permissions.roles, heads: [chosen] } });
  await a.adoptContinuation(record);
  await until(() => a.permissions.ready, 30000);

  // Bob is still on the retired branch. He proves the vault key, and is handed the choice —
  // nothing he writes reaches the vault until he has adopted it.
  connect(a, b);
  await until(() => b.continuation === 1, RECOVERY_MS);
  assert.equal(a.continuation, 1);
  await until(() => b.permissions.heads.size === 1 && b.permissions.ready, RECOVERY_MS);
  assert.equal(b.permissions.hash, a.permissions.hash, 'the same continuation');
  assert.equal(await textOf(b, 'Plan.md'), 'plan one\n', 'his notes came across with the continuation');

  // And a write from him now lands: the fence refused the branch, not the person. The link
  // that carried the record re-proved on the new generation, so it is still the one in use.
  await until(() => a.online().includes(b.device.publicKey.toString('hex')), RECOVERY_MS);
  await b.write('Plan.md', 'plan one\nbob is back\n');
  await until(async () => (await a.read('Plan.md')) === 'plan one\nbob is back\n', RECOVERY_MS);
});

test('two different copies chosen for one recovery stop it rather than pick one', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan one\n' });
  await until(() => a.permissions.ready);
  const incident = continuity.newIncidentId();
  const first = continuity.makeContinuation({ shared: a, incident, packet: a.permissions.packet(), cont: 1 });
  await a.adoptContinuation(first);
  await until(() => a.permissions.ready, 30000);

  assert.equal((await a.adoptContinuation(first)).already, true, 'the same decision is idempotent');
  await a.changePermissions({ memberPins: true });
  const conflicting = continuity.makeContinuation({ shared: a, incident, cont: 1, packet: a.permissions.packet() });
  await assert.rejects(a.adoptContinuation(conflicting), /Two different continuations/);
  assert.equal(a.permissions.ready, false, 'a conflicting signed choice freezes publication');
  assert.equal(a.continuity().kind, 'conflict');
});
