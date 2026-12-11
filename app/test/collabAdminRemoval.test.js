'use strict';
/*
 * Stage 2 over a real HyperDHT: the creator gives an administrator's device the power to remove members; the
 * creator goes offline and that administrator removes a member with a key change only it signed; everyone
 * else moves to the new key and the removed device gets nothing. An administrator without the power, an
 * ordinary member, and a removal of the creator or another administrator are all refused.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const grants = require('../src/main/collab/grants');
const sets = require('../src/main/collab/grantSet');
const members = require('../src/main/collab/members');
const grantIssue = require('../src/main/collab/grantIssue');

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

test('a key change signed by a member device needs a live administer grant and removes no one protected', () => {
  const admin = keys.newSigningPair(), vaultId = keys.vaultIdFor(admin.publicKey);
  const boss = keys.newSigningPair(), other = keys.newSigningPair(), target = keys.newSigningPair();
  const hex = (p) => p.publicKey.toString('hex');
  const key = keys.newVaultKey();
  const make = (signer, removed) => members.encodeRotation(members.makeRotation({ vaultId, epoch: 1, key, removed, keep: [hex(boss)], adminSecretKey: signer.secretKey, by: hex(signer) }));
  const grant = grants.sign(vaultId, hex(boss), { kind: 'administer', limit: 8, notAfter: Math.floor(Date.now() / 1000) + 3600, generation: 1 }, boss.secretKey);
  const set = sets.signSet(vaultId, 1, [grant], admin.secretKey);
  const options = { grantSet: set, protect: new Set([hex(other)]) };
  assert.ok(members.readRotation(make(boss, [hex(target)]), admin.publicKey, vaultId, options), 'a holder of the power signs a key change');
  assert.throws(() => members.readRotation(make(boss, [hex(target)]), admin.publicKey, vaultId, { grantSet: null }), /no authority to remove members/);
  assert.throws(() => members.readRotation(make(other, [hex(target)]), admin.publicKey, vaultId, options), /no authority to remove members/, 'a device the list does not name');
  assert.throws(() => members.readRotation(make(boss, [hex(other)]), admin.publicKey, vaultId, options), /cannot remove the vault’s creator or another administrator/);
  const lesser = sets.signSet(vaultId, 2, [grants.sign(vaultId, hex(boss), { kind: 'invite', limit: 8, notAfter: Math.floor(Date.now() / 1000) + 3600, generation: 2 }, boss.secretKey)], admin.secretKey);
  assert.throws(() => members.readRotation(make(boss, [hex(target)]), admin.publicKey, vaultId, { grantSet: lesser }), /no authority to remove members/, 'an invite grant is not the power to remove');
  const forged = sets.signSet(vaultId, 3, [grant].map((g) => ({ ...g, generation: 1 })), boss.secretKey);
  assert.throws(() => members.readRotation(make(boss, [hex(target)]), admin.publicKey, vaultId, { grantSet: forged }), /no authority to remove members/, 'a list the holder signed himself');
});

test('the creator gives an administrator the power; with the creator offline it removes a member', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-admin-removal-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set(), macs = {};
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.add(service); macs[name] = await service.start();
  }
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const { alice, bob, carol, dave } = macs;
  const folder = async (name) => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };

  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  for (const [name, service] of [['Bob', bob], ['Carol', carol], ['Dave', dave]]) await service.join({ invite: await alice.invite(id), root: await folder(name), alias: name });
  await until(() => alice.live(id).roster.list().length === 4);
  for (const service of [alice, bob, carol, dave]) await until(() => service.live(id).permissions.ready);
  const device = async (service) => keys.deviceFor(await service.secrets.device(), id).publicKey.toString('hex');
  const [aliceHex, bobHex, carolHex, daveHex] = [await device(alice), await device(bob), await device(carol), await device(dave)];

  // Only an administrator can be given the power, and only the creator can give it.
  await assert.rejects(grantIssue.offer(alice.live(id), bobHex, 'administer'), /Appoint this device as an administrator first/);
  await alice.setAdmin(id, bobHex, true);
  await alice.setAdmin(id, daveHex, true);
  await until(() => bob.live(id).permissions.isAdmin(bobHex));
  await assert.rejects(grantIssue.offer(bob.live(id), daveHex, 'administer'), /Only the vault’s creator can give a member a power/);
  const published = await grantIssue.offer(alice.live(id), bobHex, 'administer');
  assert.equal(published.generation, 1);
  await until(() => grantIssue.has(bob.live(id), bobHex, 'administer'));
  assert.equal(bob.live(id).members().find((m) => m.device === bobHex).manager, true);
  assert.equal((await bob.status(id)).canManageMembers, true);
  assert.equal((await dave.status(id)).canManageMembers, false);

  // The creator goes offline. An administrator without the power, and an ordinary member, are refused.
  running.delete(alice); await alice.close();
  await assert.rejects(dave.remove(id, carolHex), /Only the person who created the vault, or an administrator they chose/);
  await assert.rejects(carol.remove(id, daveHex), /Only the person who created the vault, or an administrator they chose/);
  // The administrator with the power cannot remove the creator or another administrator.
  await assert.rejects(bob.remove(id, aliceHex), /The vault’s creator cannot be removed/);
  await assert.rejects(bob.remove(id, daveHex), /Only the vault’s creator can remove an administrator/);

  const removed = await bob.remove(id, carolHex);
  assert.deepEqual(removed.removed, [carolHex]);
  assert.equal(removed.epoch, 1);
  await until(() => dave.live(id).epoch === 1, 40000);
  await until(() => carol.live(id).disabled === 'removed', 40000);
  assert.equal(bob.live(id).roster.list().some((m) => m.device === carolHex), false);
});

test('taking the power back: the next list leaves the grant out and the administrator can no longer remove', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-admin-revoke-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set(), macs = {};
  for (const name of ['alice', 'bob', 'carol']) {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.add(service); macs[name] = await service.start();
  }
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const { alice, bob, carol } = macs;
  const folder = async (name) => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };
  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  for (const [name, service] of [['Bob', bob], ['Carol', carol]]) await service.join({ invite: await alice.invite(id), root: await folder(name), alias: name });
  await until(() => alice.live(id).roster.list().length === 3);
  for (const service of [alice, bob, carol]) await until(() => service.live(id).permissions.ready);
  const bobHex = keys.deviceFor(await bob.secrets.device(), id).publicKey.toString('hex');
  const carolHex = keys.deviceFor(await carol.secrets.device(), id).publicKey.toString('hex');
  await alice.setAdmin(id, bobHex, true);
  await until(() => bob.live(id).permissions.isAdmin(bobHex));
  await grantIssue.offer(alice.live(id), bobHex, 'administer');
  await until(() => grantIssue.has(bob.live(id), bobHex, 'administer'));
  const second = await grantIssue.revoke(alice.live(id), bobHex, 'administer');
  assert.equal(second.generation, 2);
  assert.deepEqual(second.grants, []);
  await until(() => bob.live(id).grantSet?.generation === 2);
  assert.equal(grantIssue.has(bob.live(id), bobHex, 'administer'), false);
  await assert.rejects(bob.remove(id, carolHex), /Only the person who created the vault, or an administrator they chose/);
});
