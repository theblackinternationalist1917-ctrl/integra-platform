'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const g = require('../src/main/collab/grants');
const s = require('../src/main/collab/grantSet');
const a = require('../src/main/collab/admission');

const creator = keys.newSigningPair();
const vaultId = keys.vaultIdFor(creator.publicKey);
const adminPublicKey = creator.publicKey;
const alicePair = keys.newSigningPair();   // a member's Mac
const bobPair = keys.newSigningPair();     // the Mac that joins
const mallory = keys.newSigningPair();
const alice = keys.deviceFor(alicePair, vaultId);
const bob = keys.deviceFor(bobPair, vaultId);
const malloryDevice = keys.deviceFor(mallory, vaultId);
const aliceId = alice.publicKey.toString('hex');
const NOW = 1793385000;

const inviteGrant = (generation, { device = alice, notAfter = NOW + 86400, limit = 3 } = {}) =>
  g.sign(vaultId, device.publicKey.toString('hex'), { kind: 'invite', limit, notAfter, generation }, device.secretKey);
const set = (generation, list) => s.signSet(vaultId, generation, list, creator.secretKey);

// Alice holds a live invite grant at generation 7; the creator's signed set is the authority.
const aliceGrant = inviteGrant(7);
const setAt7 = set(7, [aliceGrant]);
const delegated = (grant = aliceGrant, member = alice, joining = bob) =>
  a.admitWithGrant(vaultId, a.grantedTicket(vaultId, member), grant, member, joining);
const opts = (grantSet = setAt7, over = {}) =>
  ({ vaultId, adminPublicKey, device: bob.publicKey, grantSet, now: NOW, ...over });

test('a ticket a member mints from its own grant admits the joining device, and the chain is recorded', () => {
  const cred = delegated();
  const admitted = a.checkCredential(cred, opts());
  assert.ok(admitted, 'root → grant → ticket → device walks clean');
  assert.equal(admitted.creator, false, 'not the creator’s own device');
  assert.equal(admitted.via, aliceId, 'the credential records the member device it came through');
  assert.deepEqual(admitted.grant, { device: aliceId, kind: 'invite', generation: 7 }, 'and the grant identity it used');
  assert.equal(admitted.ticket, cred.t);
  assert.equal(a.admissionReason(cred, opts()), null, 'an admitted credential has no refusal');
  assert.deepEqual(a.plainCredential(cred), cred, 'the relay form keeps every field');
  assert.deepEqual(a.liveInviteGrant(setAt7, vaultId, aliceId, NOW), a.liveInviteGrant(setAt7, vaultId, aliceId, NOW));
  assert.equal(a.liveInviteGrant(setAt7, vaultId, aliceId, NOW).generation, 7, 'the authority is the grant the set holds');
  assert.equal(a.liveInviteGrant(setAt7, vaultId, malloryDevice.publicKey.toString('hex'), NOW), null);
  // The consent bind names one device: the same credential does not admit another.
  assert.equal(a.checkCredential(cred, opts(setAt7, { device: malloryDevice.publicKey })), null);
});

test('a withdrawn or run-out grant refuses the invitation in words a person understands', () => {
  const cred = delegated();
  const withoutAlice = set(8, []);   // the creator moved past generation 7 and dropped Alice's grant
  assert.equal(a.checkCredential(cred, opts(withoutAlice)), null, 'a revoked grant admits nobody');
  assert.match(a.admissionReason(cred, opts(withoutAlice)), /grant the vault’s creator has withdrawn/, 'and says so');
  const ranOut = set(7, [inviteGrant(7, { notAfter: NOW - 1 })]);
  assert.equal(a.checkCredential(cred, opts(ranOut)), null, 'a grant past its notAfter admits nobody');
  assert.match(a.admissionReason(cred, opts(ranOut)), /no longer valid/);
  assert.equal(a.liveInviteGrant(ranOut, vaultId, aliceId, NOW), null, 'and it is not a live grant');
  // A grant of another kind is not an invitation grant, however live it is.
  const rotateOnly = set(7, [g.sign(vaultId, aliceId, { kind: 'rotate', limit: 1, notAfter: NOW + 86400, generation: 7 }, alice.secretKey)]);
  assert.equal(a.checkCredential(cred, opts(rotateOnly)), null);
  assert.match(a.admissionReason(cred, opts(rotateOnly)), /withdrawn/);
});

test('a member cannot mint the authority it lacks: only the creator’s set admits', () => {
  const malloryId = malloryDevice.publicKey.toString('hex');
  const selfMade = g.sign(vaultId, malloryId, { kind: 'invite', limit: 3, notAfter: NOW + 86400, generation: 7 }, malloryDevice.secretKey);
  const cred = a.admitWithGrant(vaultId, a.grantedTicket(vaultId, malloryDevice), selfMade, malloryDevice, bob);
  assert.equal(a.checkCredential(cred, opts()), null, 'a member-signed grant is not authority — the signed set is');
  assert.match(a.admissionReason(cred, opts()), /withdrawn/);
  const selfSet = s.signSet(vaultId, 7, [selfMade], malloryDevice.secretKey);
  assert.equal(s.verifySet(selfSet, { vaultId, publicKey: adminPublicKey }), null, 'a member cannot sign a set the creator’s key stands behind');
  assert.equal(a.checkCredential(cred, opts(selfSet)), null, 'nor does a set signed by a member carry authority');
  assert.match(a.admissionReason(cred, opts(selfSet)), /not one its creator signed/, 'and the refusal says which list failed');
  // A grant the creator lists but the member never signed admits nobody: the signature is checked here.
  assert.equal(a.checkCredential(delegated(), opts(set(7, [{ ...aliceGrant, limit: 64 }]))), null);
  assert.match(a.admissionReason(delegated(), opts(set(7, [{ ...aliceGrant, limit: 64 }]))), /no longer valid/);
});

test('a grant of another vault, and a set of another vault, confer no authority here', () => {
  const other = keys.newSigningPair();
  const otherVault = keys.vaultIdFor(other.publicKey);
  const foreignGrant = g.sign(otherVault, aliceId, { kind: 'invite', limit: 3, notAfter: NOW + 86400, generation: 7 }, alice.secretKey);
  assert.throws(() => s.signSet(vaultId, 7, [foreignGrant], creator.secretKey), /Invalid invite grant set/, 'a foreign grant cannot enter this vault’s set');
  const foreignSet = s.signSet(otherVault, 7, [foreignGrant], other.secretKey);
  assert.equal(s.verifySet(foreignSet, { vaultId, publicKey: adminPublicKey }), null);
  assert.equal(a.liveInviteGrant(foreignSet, vaultId, aliceId, NOW), null, 'a set of another vault is not this vault’s authority');
  assert.equal(a.checkCredential(delegated(), opts(foreignSet)), null, 'and it admits nobody here');
});

test('a delegated credential is refused when the verifier holds no signed set, or a device that did not consent', () => {
  const cred = delegated();
  assert.equal(a.checkCredential(cred, { vaultId, adminPublicKey, device: bob.publicKey, now: NOW }), null, 'no set, no authority');
  assert.match(a.admissionReason(cred, { vaultId, adminPublicKey, device: bob.publicKey, now: NOW }), /not one its creator signed/);
  const { d, ...unbound } = cred;
  assert.equal(a.checkCredential(unbound, opts()), null, 'a credential without the device’s own consent is not admitted');
  const rebound = a.bindGranted(vaultId, cred, malloryDevice);
  assert.equal(a.checkCredential(rebound, opts()), null, 'a consent signed by another device does not admit this one');
  assert.equal(a.checkCredential(rebound, opts(setAt7, { device: malloryDevice.publicKey })), null, 'nor does the ticket name that device');
});

test('the creator’s own paths are unchanged, and an edited credential still refuses', () => {
  assert.deepEqual(a.checkCredential(a.admitByAdmin(vaultId, creator.secretKey, bob.publicKey), opts()), { ticket: null, creator: true });
  const ticket = a.newTicket(vaultId, creator.secretKey);
  assert.equal(a.ticketValid(vaultId, adminPublicKey, ticket.seed, ticket.sig), true);
  const cred = a.admitWithTicket(vaultId, ticket, bob);
  assert.deepEqual(a.checkCredential(cred, opts()), { ticket: cred.t, creator: false });
  assert.equal(a.checkCredential({ ...cred, t: aliceId }, opts()), null, 'an edited ticket key is refused');
  assert.equal(a.checkCredential(cred, opts(setAt7, { adminPublicKey: mallory.publicKey })), null, 'only the creator’s ticket verifies against the admin key');
  assert.equal(a.admissionReason({ a: 'ff' }, opts()), 'That admission is not one Integra can read.');
  assert.equal(a.checkCredential({ ...delegated(), via: aliceId.toUpperCase() }, opts()), null, 'a via key is hex, lower case, exactly 32 bytes');
});
