'use strict';
/*
 * Invitations over a real HyperDHT. Any member may invite by default, so with the creator offline a
 * member's code admits a new device that then syncs. An administrator can cut every invitation (a signed
 * permission): nobody mints a code and nobody new is let in, while members already in stay. The
 * creator-signed grant set still crosses the wire, and a list the creator did not sign is refused.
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
const delegation = require('../src/main/collab/delegation');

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

async function room(t, names) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-invites-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set(), macs = {};
  for (const name of names) {
    const service = new CollabService({ dataDir: path.join(base, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.add(service); macs[name] = await service.start();
  }
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const folder = async (name) => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };
  return { base, macs, running, folder };
}

test('any member invites while the creator is offline; the new device syncs from that member alone', async (t) => {
  const { macs: { alice, bob, dave }, running, folder } = await room(t, ['alice', 'bob', 'dave']);
  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  await alice.setMemberInvites(id, true);
  const bobRoot = await folder('Bob');
  await bob.join({ invite: await alice.invite(id), root: bobRoot, alias: 'Bob' });
  await until(() => alice.live(id)?.roster.list().length === 2);
  await until(() => bob.live(id)?.permissions.ready && bob.live(id).permissions.memberInvites);
  running.delete(alice); await alice.close();
  await fs.writeFile(path.join(bobRoot, 'Hello.md'), 'Written while the creator was away\n');
  const code = await bob.invite(id);
  assert.equal(keys.decodeInvite(code).delegated, true);
  const daveRoot = await folder('Dave');
  await dave.join({ invite: code, root: daveRoot, alias: 'Dave' });
  await until(async () => (await fs.readFile(path.join(daveRoot, 'Hello.md'), 'utf8')) === 'Written while the creator was away\n', 40000);
  assert.equal(bob.live(id).roster.list().length, 3, 'Bob counts Alice, himself and Dave');
});

test('cutting all invitations stops new codes and new devices, and members already in stay', async (t) => {
  const { macs: { alice, bob, carol, dave }, folder } = await room(t, ['alice', 'bob', 'carol', 'dave']);
  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  await alice.setMemberInvites(id, true);
  await bob.join({ invite: await alice.invite(id), root: await folder('Bob'), alias: 'Bob' });
  await until(() => alice.live(id)?.permissions.ready && bob.live(id)?.permissions.ready && bob.live(id).permissions.memberInvites);
  const early = await bob.invite(id);

  assert.equal((await alice.setInvites(id, false)).invitesOff, true);
  await until(() => bob.live(id).permissions.invitesOff === true);
  await assert.rejects(bob.invite(id), /Invitations are turned off/);
  await assert.rejects(alice.invite(id), /Invitations are turned off/);

  // A code made before the cut admits no one new.
  const carolRoot = await folder('Carol');
  await carol.join({ invite: early, root: carolRoot, alias: 'Carol' });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  assert.equal(alice.live(id).roster.list().length, 2, 'the creator and Bob; Carol is not let in');
  assert.equal(bob.live(id).roster.list().length, 2);

  // Turned back on, members can invite again.
  await alice.setInvites(id, true);
  await until(() => bob.live(id).permissions.invitesOff === false);
  const code = await bob.invite(id);
  await dave.join({ invite: code, root: await folder('Dave'), alias: 'Dave' });
  await until(() => alice.live(id).roster.list().some((m) => m.alias === 'Dave'), 40000);
});

test('the creator-signed grant set reaches a member; a list the member signed himself is refused', async (t) => {
  const { base, macs: { alice, bob }, folder } = await room(t, ['alice', 'bob']);
  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Reading group', alias: 'Alice' });
  await bob.join({ invite: await alice.invite(id), root: await folder('Bob'), alias: 'Bob' });
  await until(() => alice.live(id)?.roster.list().length === 2);
  const admin = await alice.secrets.vault(id);
  const bobDevice = keys.deviceFor(await bob.secrets.device(), id);
  const grant = grants.sign(id, bobDevice.publicKey.toString('hex'), { kind: 'invite', limit: 8, notAfter: Math.floor(Date.now() / 1000) + 3600, generation: 1 }, bobDevice.secretKey);
  const first = sets.signSet(id, 1, [grant], admin.adminSecretKey);
  assert.equal(await delegation.accept(alice.live(id), first), true);
  await until(() => bob.live(id).grantSet?.generation === 1);
  assert.equal((await sets.loadSet(sets.setFile(path.join(base, 'bob-userdata', 'collab'), id), { vaultId: id, publicKey: alice.live(id).adminPublicKey })).generation, 1, 'and is kept on disk');
  await assert.rejects(delegation.accept(bob.live(id), sets.signSet(id, 1, [grant], bobDevice.secretKey)), /not signed by this vault’s creator/);
  assert.equal(await delegation.accept(bob.live(id), first), false, 'the same generation again is not a change');
});
