'use strict';
/* Stage 3: handing the vault's administration to a successor along a signed chain. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const chain = require('../src/main/collab/authorityChain');
const admission = require('../src/main/collab/admission');
const members = require('../src/main/collab/members');
const sets = require('../src/main/collab/grantSet');
const grants = require('../src/main/collab/grants');
const { makeRoles, readRoles } = require('../src/main/collab/permissions');

const hex = (p) => p.publicKey.toString('hex');
function world() {
  const root = keys.newSigningPair(), next = keys.newSigningPair(), later = keys.newSigningPair();
  const successor = keys.newSigningPair(), vault = keys.vaultIdFor(root.publicKey);
  const heads = { rotation: 2, grants: 3, roles: 4, recovery: 1 };
  const link = (from, fromSecret, to, toSecret, generation, previous, receipt = heads) => {
    const transfer = chain.makeTransfer({ vault, generation, from: from, to, successor: hex(successor), heads, previous, fromSecret });
    return { transfer, acceptance: chain.makeAcceptance(transfer, { toSecret, deviceSecret: successor.secretKey, receipt }) };
  };
  return { root, next, later, successor, vault, heads, link };
}

test('a transfer needs the outgoing key’s signature and the successor’s key and device to accept it', () => {
  const w = world(), previous = chain.build(w.root.publicKey, w.vault).hashes[0];
  const good = w.link(w.root.publicKey, w.root.secretKey, w.next.publicKey, w.next.secretKey, 1, previous);
  const built = chain.build(w.root.publicKey, w.vault, [good]);
  assert.equal(built.keys.length, 2);
  assert.equal(chain.headKey(chain.attach(Buffer.from(w.root.publicKey), built)).toString('hex'), hex(w.next));
  const stranger = keys.newSigningPair();
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link(w.root.publicKey, stranger.secretKey, w.next.publicKey, w.next.secretKey, 1, previous)]), /not signed by the vault’s current authority/);
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link(w.root.publicKey, w.root.secretKey, w.next.publicKey, stranger.secretKey, 1, previous)]), /did not accept/);
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link(w.root.publicKey, w.root.secretKey, w.next.publicKey, w.next.secretKey, 1, previous, { ...w.heads, rotation: 1 })]), /does not yet hold the vault state/);
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [w.link(w.root.publicKey, w.root.secretKey, w.next.publicKey, w.next.secretKey, 2, previous)]), /Bad authority link/);
  assert.throws(() => chain.build(w.root.publicKey, w.vault, [good, w.link(w.root.publicKey, w.root.secretKey, w.later.publicKey, w.later.secretKey, 2, chain.linkHash(good))]), /does not follow the vault’s current authority/);
});

test('two different successors for one generation are a fork, refused', () => {
  const w = world(), authority = chain.build(w.root.publicKey, w.vault);
  const one = w.link(w.root.publicKey, w.root.secretKey, w.next.publicKey, w.next.secretKey, 1, authority.hashes[0]);
  const two = w.link(w.root.publicKey, w.root.secretKey, w.later.publicKey, w.later.secretKey, 1, authority.hashes[0]);
  assert.equal(chain.extend(authority, w.vault, one), true);
  assert.equal(chain.extend(authority, w.vault, one), false, 'the same link again is nothing new');
  assert.throws(() => chain.extend(authority, w.vault, two), /Two successors for authority generation 1/);
});

test('a retired key’s numbered records verify only up to the heads it handed over with', () => {
  const w = world(), root = Buffer.from(w.root.publicKey);
  const authority = chain.build(root, w.vault);
  chain.extend(authority, w.vault, w.link(root, w.root.secretKey, w.next.publicKey, w.next.secretKey, 1, authority.hashes[0]));
  chain.attach(root, authority);
  const key = keys.newVaultKey();
  const rotation = (secret, epoch) => members.encodeRotation(members.makeRotation({ vaultId: w.vault, epoch, key, removed: [], keep: [], adminSecretKey: secret }));
  assert.ok(members.readRotation(rotation(w.root.secretKey, 2), root, w.vault), 'the old authority’s key change up to its heads still reads');
  assert.throws(() => members.readRotation(rotation(w.root.secretKey, 3), root, w.vault), /not signed by the vault’s creator/, 'but not a later one');
  assert.ok(members.readRotation(rotation(w.next.secretKey, 3), root, w.vault), 'the new authority signs the next');
  const device = hex(w.successor);
  assert.ok(readRoles(makeRoles(w.vault, 4, device, [], w.root.secretKey), w.vault, root));
  assert.throws(() => readRoles(makeRoles(w.vault, 5, device, [], w.root.secretKey), w.vault, root), /Invalid administrator designation/);
  assert.ok(readRoles(makeRoles(w.vault, 5, device, [], w.next.secretKey), w.vault, root));
  const grant = grants.sign(w.vault, device, { kind: 'invite', limit: 8, notAfter: Math.floor(Date.now() / 1000) + 3600, generation: 1 }, w.successor.secretKey);
  assert.ok(sets.verifySet(sets.signSet(w.vault, 3, [grant], w.root.secretKey), { vaultId: w.vault, publicKey: root }));
  assert.equal(sets.verifySet(sets.signSet(w.vault, 4, [grant], w.root.secretKey), { vaultId: w.vault, publicKey: root }), null);
  assert.ok(sets.verifySet(sets.signSet(w.vault, 4, [grant], w.next.secretKey), { vaultId: w.vault, publicKey: root }));
});

test('after a transfer the old creator keeps its seat but is not the creator, and its tickets are marked retired', () => {
  const w = world(), root = Buffer.from(w.root.publicKey), oldDevice = keys.newSigningPair(), newDevice = keys.newSigningPair(), joiner = keys.newSigningPair();
  const authority = chain.build(root, w.vault);
  chain.extend(authority, w.vault, w.link(root, w.root.secretKey, w.next.publicKey, w.next.secretKey, 1, authority.hashes[0]));
  chain.attach(root, authority);
  const options = (device) => ({ vaultId: w.vault, adminPublicKey: root, device: device.publicKey });
  const oldCreator = admission.admitByAdmin(w.vault, w.root.secretKey, oldDevice.publicKey);
  const newCreator = admission.admitByAdmin(w.vault, w.next.secretKey, newDevice.publicKey);
  assert.deepEqual([admission.checkCredential(oldCreator, options(oldDevice)).creator, !!admission.checkCredential(oldCreator, options(oldDevice)).retired], [false, true]);
  assert.deepEqual([admission.checkCredential(newCreator, options(newDevice)).creator, !!admission.checkCredential(newCreator, options(newDevice)).retired], [true, false]);
  const oldTicket = admission.newTicket(w.vault, w.root.secretKey), newTicket = admission.newTicket(w.vault, w.next.secretKey);
  assert.equal(admission.ticketValid(w.vault, root, oldTicket.seed, oldTicket.sig), true, 'an old ticket still reads');
  const viaOld = admission.checkCredential(admission.admitWithTicket(w.vault, oldTicket, joiner), options(joiner));
  const viaNew = admission.checkCredential(admission.admitWithTicket(w.vault, newTicket, joiner), options(joiner));
  assert.equal(viaOld.retired, true);
  assert.equal(!!viaNew.retired, false);
});
