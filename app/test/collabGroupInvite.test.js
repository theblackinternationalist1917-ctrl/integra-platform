'use strict';
/*
 * Group invite codes and contact codes (plan 03 §5.5): the code format, the signed claim that puts a newcomer in the
 * named groups, and two Macs on a local testnet — a group code, and a contact code that makes a direct space.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const groups = require('../src/main/collab/groups');
const claims = require('../src/main/collab/inviteClaims');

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

const VAULT = 'ab'.repeat(16);
const G1 = '11'.repeat(16), G2 = '22'.repeat(16);
const device = keys.newSigningPair();
const admin = keys.newSigningPair();
const base = { key: keys.newVaultKey(), epoch: 2, adminPublicKey: admin.publicKey, name: 'Field team' };

test('a purpose code carries its groups and direct flag, signed by the inviting device, and older readers refuse it in words', () => {
  const code = claims.purposeCode(VAULT, device, { ...base, groups: [G2, G1] });
  const read = keys.decodeInvite(code);
  assert.deepEqual(read.groups, [G1, G2], 'sorted');
  assert.equal(read.direct, false);
  assert.equal(read.delegated, true);
  assert.equal(read.via, device.publicKey.toString('hex'));
  assert.equal(read.name, 'Field team');
  const claim = claims.claimOf(read);
  assert.deepEqual(claim.value.groups, [G1, G2]);
  const direct = keys.decodeInvite(claims.purposeCode(VAULT, device, { ...base, direct: true }));
  assert.equal(direct.direct, true);
  assert.deepEqual(direct.groups, []);
  assert.equal(claims.claimOf(direct), null, 'a contact code names no groups');
  // A cut-off or changed code is caught by the checksum; a newer version says so.
  assert.throws(() => keys.decodeInvite(code.slice(0, -6)), /incomplete|mistyped/);
  const raw = Buffer.from(code, 'base64url'); raw[0] = keys.PURPOSE_VERSION + 1;
  assert.throws(() => keys.decodeInvite(raw.toString('base64url')), /newer Integra|incomplete|mistyped/);
  assert.throws(() => claims.purposeCode(VAULT, device, { ...base, groups: Array(13).fill(0).map((_, i) => i.toString(16).padStart(32, '0')) }), /up to 12/);
});

// Alice (creator) and Bob (joined on a code). The claim is Bob's; the groups are Alice's.
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), eve = keys.newSigningPair();
const T_BOB = 'b0'.repeat(32), T_EVE = 'e0'.repeat(32);
const hex = (d) => d.publicKey.toString('hex');
const members = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: T_BOB }];
const isAdmin = (d) => d === hex(alice);
const personOf = (d) => (d === hex(alice) ? 'creator' : d === hex(bob) ? T_BOB : d === hex(eve) ? T_EVE : null);
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
const check = (before, after, author, extra = {}) => claims.validateClaims(before, after, { vaultId: VAULT, author: hex(author), isAdmin: isAdmin(hex(author)), personOf, ...extra });
/** A claim for ticket `ticketPub` signed by `signer`, as the joiner would post it. */
const claimBy = (signer, ticketPub, ids) => {
  const sig = keys.sign(Buffer.concat([Buffer.from('integra/invite-groups/v1'), Buffer.from(VAULT, 'hex'), Buffer.from(ticketPub, 'hex'), ...ids.map((g) => Buffer.from(g, 'hex'))]), signer.secretKey).toString('hex');
  return { groups: ids, via: hex(signer), sig };
};

test('a claim is posted by the person it admitted, with the inviter’s real signature, and never changed', () => {
  const doc = new Y.Doc(), before = copy(doc);
  doc.getMap('claims').set(T_BOB, claimBy(alice, T_BOB, [G1]));
  check(before, doc, bob);
  assert.throws(() => check(before, doc, eve), /posted by the person it admitted/);
  const forged = new Y.Doc();
  forged.getMap('claims').set(T_BOB, claimBy(alice, T_EVE, [G1]));
  assert.throws(() => check(before, forged, bob), /not signed by the member/);
  const swapped = new Y.Doc();
  swapped.getMap('claims').set(T_BOB, { ...claimBy(alice, T_BOB, [G1]), groups: [G2] });
  assert.throws(() => check(before, swapped, bob), /not signed by the member/, 'swapping the groups breaks the signature');
  const later = copy(doc); later.getMap('claims').set(T_BOB, claimBy(alice, T_BOB, [G2]));
  assert.throws(() => check(doc, later, bob), /cannot be changed/);
  const cleared = copy(doc); cleared.getMap('claims').delete(T_BOB);
  assert.throws(() => check(doc, cleared, bob), /Only the creator or an administrator clears/);
  check(doc, cleared, alice);
  assert.throws(() => check(before, doc, bob, { locked: true }), /locked/);
});

test('an administrator puts the newcomer in the named groups; a claim from a non-manager changes nothing', () => {
  const doc = new Y.Doc();
  const g1 = groups.saveGroup(doc, { name: 'Field team', people: ['creator'], device: alice, members, isAdmin });
  const g2 = groups.saveGroup(doc, { name: 'Editors', people: ['creator'], device: alice, members, isAdmin });
  doc.getMap('claims').set(T_BOB, claimBy(alice, T_BOB, [g1]));
  const apply = (device) => claims.applyClaims(doc, { vaultId: VAULT, device, members, isAdmin });
  assert.equal(apply(bob), 0, 'only an administrator’s computer applies claims');
  assert.equal(apply(alice), 1);
  const read = (id) => groups.readGroups(doc).find((g) => g.id === id);
  assert.ok(read(g1).people.includes(T_BOB));
  assert.ok(!read(g2).people.includes(T_BOB), 'and only the named group');
  assert.equal(doc.getMap('claims').size, 0, 'the claim is cleared');
  assert.ok(groups.openKey(doc, read(g1), read(g1).epoch, bob), 'the key is handed to the newcomer’s device on the next heal');
  // A code whose inviter was never a manager.
  doc.getMap('claims').set(T_BOB, claimBy(bob, T_BOB, [g2]));
  assert.equal(apply(alice), 1);
  assert.ok(!read(g2).people.includes(T_BOB), 'a member who is no administrator cannot put anyone in a group');
});

test('naming a subgroup puts the person in its parent first', () => {
  const doc = new Y.Doc();
  const parent = groups.saveGroup(doc, { name: 'Field team', people: ['creator', T_BOB], device: alice, members, isAdmin });
  const people = [T_BOB, 'creator'].sort();
  assert.ok(people.length);
  const child = groups.saveGroup(doc, { name: 'North', people: ['creator'], device: alice, members, isAdmin, home: { version: 1, parent, archived: false, overview: '', revision: 0 } });
  groups.saveGroup(doc, { id: parent, name: 'Field team', people: ['creator'], device: alice, members, isAdmin }); // Bob out of the parent
  doc.getMap('claims').set(T_BOB, claimBy(alice, T_BOB, [child]));
  assert.equal(claims.applyClaims(doc, { vaultId: VAULT, device: alice, members, isAdmin }), 1);
  const all = groups.readGroups(doc);
  assert.ok(all.find((g) => g.id === parent).people.includes(T_BOB));
  assert.ok(all.find((g) => g.id === child).people.includes(T_BOB));
});

async function twoMacs(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-codes-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => {
    const service = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.push(service); return service.start();
  };
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, alice: await mac('alice'), bob: await mac('bob') };
}

test('live: a group code admits Bob and his claim reaches the creator’s computer, who puts him in the group', async (t) => {
  const { root, alice, bob } = await twoMacs(t);
  const aliceRoot = path.join(root, 'Field'); await fs.mkdir(aliceRoot);
  const { id } = await alice.createShared({ root: aliceRoot, name: 'Field', alias: 'Alice' });
  const shared = alice.live(id);
  const members0 = shared.roster.list();
  const gid = groups.saveGroup(shared.docs.index, { name: 'Field team', people: ['creator'], device: shared.device, members: members0, isAdmin: (d) => shared.permissions.isAdmin(d) });
  const code = await alice.invite(id, { groups: [gid] });
  assert.equal(keys.decodeInvite(code).groups[0], gid);
  const bobRoot = path.join(root, 'Bob'); await fs.mkdir(bobRoot);
  await bob.join({ invite: code, root: bobRoot, alias: 'Bob' });
  await until(() => alice.live(id).docs.index.share.has('claims') && alice.live(id).docs.index.getMap('claims').size === 1, 40000);
  const context = { vaultId: id, device: shared.device, members: shared.roster.list(), isAdmin: (d) => shared.permissions.isAdmin(d) };
  assert.equal(claims.applyClaims(shared.docs.index, context), 1);
  const person = groups.personOf(shared.roster.list().find((m) => m.alias === 'Bob' || !m.creator));
  assert.ok(groups.readGroups(shared.docs.index).find((g) => g.id === gid).people.includes(person), 'Bob is in Field team');
  await assert.rejects(() => bob.invite(id, { groups: [gid] }), /Only the creator or an administrator/);
});

test('live: a contact code makes a direct space for two, and only two', async (t) => {
  const { root, alice, bob } = await twoMacs(t);
  const home = path.join(root, 'alice-direct');
  const made = await alice.createShared({ root: home, name: 'Alice', alias: 'Alice', kind: 'direct' });
  assert.equal(made.invite, null, 'a direct space has no ordinary invite');
  await assert.rejects(() => alice.invite(made.id), /direct space is for two/);
  const code = await alice.invite(made.id, { direct: true });
  assert.equal(keys.decodeInvite(code).direct, true);
  const entry = (await alice.registry.read()).vaults[made.id];
  assert.equal(entry.kind, 'direct');
  const there = path.join(root, 'bob-direct');
  const joined = await bob.join({ invite: code, root: there, alias: 'Bob' });
  assert.equal(joined.direct, true);
  assert.equal((await bob.registry.read()).vaults[made.id].kind, 'direct');
  await until(() => alice.live(made.id).roster.list().length === 2, 40000);
  await assert.rejects(() => alice.invite(made.id, { direct: true }), /two people/);
  await assert.rejects(() => bob.invite(made.id, { direct: true }), /two people/);
  await assert.rejects(() => alice.invite(made.id, { direct: true, groups: [G1] }), /two people|no longer exists/);
});
