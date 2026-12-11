'use strict';
/*
 * Stage 3 over a real HyperDHT: the creator hands the vault's administration to another member without
 * copying its key. The successor can then invite and remove with the old creator offline; the old authority
 * keeps its seat but can sign nothing new, and a second successor for the same generation is refused.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const chain = require('../src/main/collab/authorityChain');
const members = require('../src/main/collab/members');
const handover = require('../src/main/collab/handover');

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

test('the creator hands the vault over; the successor invites and removes with the old creator offline', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-handover-')));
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
  for (const [name, service] of [['Bob', bob], ['Carol', carol]]) await service.join({ invite: await alice.invite(id), root: await folder(name), alias: name });
  await until(() => alice.live(id).roster.list().length === 3);
  for (const service of [alice, bob, carol]) await until(() => service.live(id).permissions.ready);
  const device = async (service) => keys.deviceFor(await service.secrets.device(), id).publicKey.toString('hex');
  const [aliceHex, bobHex, carolHex] = [await device(alice), await device(bob), await device(carol)];
  const oldSecret = (await alice.secrets.vault(id)).adminSecretKey;

  // A member who is not online, or the creator itself, cannot be handed the vault.
  await assert.rejects(Promise.resolve().then(() => handover.start(alice.live(id), aliceHex)), /Choose another member/);
  await assert.rejects(Promise.resolve().then(() => handover.start(bob.live(id), carolHex)), /Only the vault’s creator can hand it over/);

  const done = await handover.start(alice.live(id), bobHex);
  assert.equal(done.generation, 1);
  for (const service of [alice, bob, carol]) await until(() => chain.generationOf(service.live(id).adminPublicKey) === 1);
  assert.equal((await alice.secrets.vault(id)).adminSecretKey, undefined, 'the old creator no longer holds an administration key');
  assert.ok((await bob.secrets.vault(id)).adminSecretKey, 'the successor holds its own');
  assert.notDeepEqual((await bob.secrets.vault(id)).adminSecretKey, oldSecret, 'and it is not the old one');
  await until(() => bob.live(id).permissions.roles.creator === bobHex, 40000);
  await until(() => alice.live(id).permissions.roles.creator === bobHex, 40000);
  assert.equal(bob.live(id).permissions.isCreator, true);
  assert.equal(alice.live(id).permissions.isCreator, false);
  await until(() => bob.live(id).members().find((m) => m.device === aliceHex)?.creator === false);
  await until(() => bob.live(id).members().find((m) => m.device === bobHex)?.creator === true);

  // The old authority can sign nothing new: its key change and a second successor are both refused.
  const stale = members.encodeRotation(members.makeRotation({ vaultId: id, epoch: 5, key: keys.newVaultKey(), removed: [carolHex], keep: [], adminSecretKey: oldSecret }));
  assert.throws(() => members.readRotation(stale, bob.live(id).adminPublicKey, id), /not signed by the vault’s creator/);
  const rival = keys.newSigningPair(), pretender = keys.newSigningPair();
  const authority = bob.live(id).adminPublicKey.authority;
  const transfer = chain.makeTransfer({ vault: id, generation: 1, from: authority.keys[0], to: rival.publicKey, successor: carolHex, heads: chain.currentHeads(), previous: authority.hashes[0], fromSecret: oldSecret });
  const link = { transfer, acceptance: chain.makeAcceptance(transfer, { toSecret: rival.secretKey, deviceSecret: pretender.secretKey, receipt: chain.currentHeads() }) };
  await assert.rejects(handover.accept(bob.live(id), [link]), /(Two successors for authority generation 1|did not accept)/);
  assert.equal(chain.generationOf(bob.live(id).adminPublicKey), 1);

  // A crash between saving the chain and dropping the old key is finished on the next start.
  await alice.secrets.setVault(id, { ...(await alice.secrets.vault(id)), adminSecretKey: oldSecret });
  running.delete(alice); await alice.close();
  const again = new CollabService({ dataDir: path.join(base, 'alice-userdata', 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
  running.add(again); await again.start();
  await until(() => again.live(id));
  await until(async () => (await again.secrets.vault(id)).adminSecretKey === undefined);
  assert.equal(again.live(id).adminSecretKey, null);
  await assert.rejects(again.remove(id, carolHex), /Only the person who created the vault, or an administrator they chose/);

  // The old creator goes offline. The successor invites a new member and removes another.
  running.delete(again); await again.close();
  const code = await bob.invite(id);
  assert.equal(keys.decodeInvite(code).delegated, true, 'member-signed: a joiner cannot read the new key');
  await dave.join({ invite: code, root: await folder('Dave'), alias: 'Dave' });
  await until(() => bob.live(id).roster.list().some((m) => m.alias === 'Dave'), 40000);
  const removed = await bob.remove(id, carolHex);
  assert.deepEqual(removed.removed, [carolHex]);
  assert.equal(removed.epoch, 1);
  await until(() => dave.live(id).epoch === 1, 40000);
  await until(() => carol.live(id).disabled === 'removed', 40000);
});
