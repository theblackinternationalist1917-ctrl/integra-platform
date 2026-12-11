'use strict';
/*
 * The join side of a member's invite (T1.4's join half, first slice): the credential a joining
 * device builds from the short delegated code alone — `admission.admitFromDelegatedInvite`.
 *
 * The code carries the inviting device (`via`) and the grant generation, never the grant row or the
 * creator-signed set, so what the joiner can hold before the set arrives is a **pending** credential.
 * These tests pin what that means:
 *   1. with the raw creator-signed set supplied, the credential walks root → grant → ticket → device
 *      and records `via` and the grant identity;
 *   2. with no set at all it admits nobody, and says the list is not one its creator signed — the
 *      pending state, never admission on trust;
 *   3. a set the creator has moved past (the grant dropped) refuses it with the withdrawn-grant words;
 *   4. the consent bind names one device, so a code handed to a third device admits that device and
 *      not the first;
 *   5. a creator's own (v3) invite, a malformed one, and a truncated ticket are refused by name;
 *   6. a ticket the member the code names did not sign is refused — `via` is not taken on its word.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const g = require('../src/main/collab/grants');
const s = require('../src/main/collab/grantSet');
const a = require('../src/main/collab/admission');

const creator = keys.newSigningPair();
const vaultId = keys.vaultIdFor(creator.publicKey);
const adminPublicKey = creator.publicKey;
const alicePair = keys.newSigningPair(); // the inviting member's Mac
const bobPair = keys.newSigningPair();   // the Mac that joins
const carolPair = keys.newSigningPair(); // a third Mac, to prove the bind names one device
const alice = keys.deviceFor(alicePair, vaultId);
const bob = keys.deviceFor(bobPair, vaultId);
const carol = keys.deviceFor(carolPair, vaultId);
const aliceId = alice.publicKey.toString('hex');
const NOW = 1793385000;

// Alice holds a live `invite` grant at generation 7; the creator's signed set is the authority.
const aliceGrant = g.sign(vaultId, aliceId, { kind: 'invite', limit: 3, notAfter: NOW + 86400, generation: 7 }, alice.secretKey);
const setAt7 = s.signSet(vaultId, 7, [aliceGrant], creator.secretKey);
const withoutAlice = s.signSet(vaultId, 8, [], creator.secretKey);

// The code Alice mints, and the decoded form the joiner's `#join` reads.
const code = (member = alice, generation = 7) => keys.encodeDelegatedInvite({
  key: keys.newVaultKey(), epoch: 3, adminPublicKey, name: 'Field notes',
  ticket: a.grantedTicket(vaultId, member), via: member.publicKey.toString('hex'), generation,
});
const opts = (grantSet, over = {}) => ({ vaultId, adminPublicKey, device: bob.publicKey, grantSet, now: NOW, ...over });

test('a delegated code becomes a credential the creator-signed set admits', () => {
  const cred = a.admitFromDelegatedInvite(keys.decodeInvite(code()), bob);
  const admitted = a.checkCredential(cred, opts(setAt7));
  assert.ok(admitted, 'root → grant → ticket → device walks clean');
  assert.equal(admitted.creator, false, 'not the creator’s own device');
  assert.equal(admitted.via, aliceId, 'the credential records the member device it came through');
  assert.deepEqual(admitted.grant, { device: aliceId, kind: 'invite', generation: 7 }, 'and the grant identity it used');
  assert.equal(admitted.ticket, cred.t);
  assert.equal(a.admissionReason(cred, opts(setAt7)), null, 'an admitted credential has no refusal');
  assert.deepEqual(a.plainCredential(cred), cred, 'the relay form keeps every field');
});

test('the credential is pending: with no creator-signed set it admits nobody, in words', () => {
  const cred = a.admitFromDelegatedInvite(keys.decodeInvite(code()), bob);
  assert.equal(a.checkCredential(cred, opts(undefined)), null, 'a pending credential admits nobody');
  assert.match(a.admissionReason(cred, opts(undefined)), /not one its creator signed/, 'and says why');
  assert.equal(a.checkCredential(cred, opts(withoutAlice)), null, 'a generation past the grant admits nobody either');
  assert.match(a.admissionReason(cred, opts(withoutAlice)), /grant the vault’s creator has withdrawn/);
});

test('the consent bind names one device, so a passed-on code admits the device it is bound to', () => {
  const decoded = keys.decodeInvite(code());
  const forBob = a.admitFromDelegatedInvite(decoded, bob);
  assert.equal(a.checkCredential(forBob, opts(setAt7, { device: carol.publicKey })), null, 'another device is not admitted');
  assert.match(a.admissionReason(forBob, opts(setAt7, { device: carol.publicKey })), /does not name this device/);
  const forCarol = a.admitFromDelegatedInvite(decoded, carol);
  assert.ok(a.checkCredential(forCarol, opts(setAt7, { device: carol.publicKey })), 'the device it was bound to is');
});

test('a creator’s own invite is not a delegated one, and a broken code is refused by name', () => {
  const own = keys.decodeInvite(keys.encodeInvite({
    key: keys.newVaultKey(), epoch: 0, adminPublicKey, name: 'Field notes',
    ticket: a.newTicket(vaultId, creator.secretKey),
  }));
  assert.equal(own.delegated, undefined, 'a creator’s invite carries no delegation');
  assert.throws(() => a.admitFromDelegatedInvite(own, bob), /not made by a member of this vault/);
  assert.throws(() => a.admitFromDelegatedInvite(null, bob), /not made by a member of this vault/);
  const shortSeed = { ...keys.decodeInvite(code()), ticket: { seed: Buffer.alloc(31), sig: Buffer.alloc(64) } };
  assert.throws(() => a.admitFromDelegatedInvite(shortSeed, bob), /not made by a member of this vault/);
});

test('a ticket the member the code names did not sign is refused in words', () => {
  // The code claims Alice issued it (`via`), but the ticket was minted with Carol's device key. Alice's
  // grant row is live and the ticket is well formed, so the only link that can refuse this is the
  // ticket signature checked against `via` — the delegated chain's forgery guard.
  const forged = keys.encodeDelegatedInvite({
    key: keys.newVaultKey(), epoch: 3, adminPublicKey, name: 'Field notes',
    ticket: a.grantedTicket(vaultId, carol), via: aliceId, generation: 7,
  });
  const cred = a.admitFromDelegatedInvite(keys.decodeInvite(forged), bob);
  assert.equal(a.checkCredential(cred, opts(setAt7)), null, 'a ticket Alice did not sign admits nobody');
  assert.match(a.admissionReason(cred, opts(setAt7)), /not issued by the member it names/);
});
