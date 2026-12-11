'use strict';
/*
 * "Members can invite people" (permissions.js memberInvites): off, only the creator and administrators make invite codes;
 * on, any member makes one for the vault, and a code a member made admits a newcomer. The check is made by every member
 * when the newcomer connects, a removed member's codes stop working, and a policy signed before the switch hashes as before.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 40000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await wait(100);
  }
}

test('live: a member’s code admits a newcomer only while members may invite, and never after the member is removed', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-member-invites-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => {
    const service = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.push(service); return service.start();
  };
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const alice = await mac('alice'), bob = await mac('bob'), carol = await mac('carol'), dave = await mac('dave'), erin = await mac('erin');
  const folder = async (name) => { const dir = path.join(root, name); await fs.mkdir(dir); return dir; };

  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Field', alias: 'Alice' });
  await bob.join({ invite: await alice.invite(id), root: await folder('Bob'), alias: 'Bob' });
  await until(() => alice.live(id).roster.list().length === 2);

  // Off (the default): a member cannot make a code.
  await assert.rejects(() => bob.invite(id), /Only the creator or an administrator can invite/);

  // On: Bob makes one, and Carol joins with it.
  await alice.setMemberInvites(id, true);
  await until(() => bob.live(id).permissions.memberInvites && bob.live(id).permissions.ready);
  const early = await bob.invite(id);
  await carol.join({ invite: early, root: await folder('Carol'), alias: 'Carol' });
  await until(() => alice.live(id).roster.list().length === 3);

  // Off again: the code Bob already made no longer admits a newcomer.
  await alice.setMemberInvites(id, false);
  await until(() => !alice.live(id).permissions.memberInvites && alice.live(id).permissions.ready);
  await dave.join({ invite: early, root: await folder('Dave'), alias: 'Dave' });
  await wait(6000);
  assert.equal(alice.live(id).roster.list().length, 3, 'Dave was not admitted');

  // On, then Bob is removed: his codes admit nobody.
  await alice.setMemberInvites(id, true);
  await until(() => alice.live(id).permissions.memberInvites && alice.live(id).permissions.ready);
  const bobHex = keys.deviceFor(await bob.secrets.device(), id).publicKey.toString('hex');
  await alice.remove(id, bobHex);
  await erin.join({ invite: early, root: await folder('Erin'), alias: 'Erin' });
  await wait(6000);
  assert.ok(!alice.live(id).roster.list().some((m) => m.alias === 'Erin'), 'Erin was not admitted with a removed member’s code');
});

test('live: a member who leaves comes back on another member’s code as the same person, with the same groups', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-member-rejoin-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => {
    const service = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 });
    running.push(service); return service.start();
  };
  t.after(async () => { for (const service of running) await service.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const alice = await mac('alice'), bob = await mac('bob'), carol = await mac('carol');
  const folder = async (name) => { const dir = path.join(root, name); await fs.mkdir(dir); return dir; };
  const groups = require('../src/main/collab/groups');

  const { id } = await alice.createShared({ root: await folder('Alice'), name: 'Field', alias: 'Alice' });
  await alice.setMemberInvites(id, true);
  await bob.join({ invite: await alice.invite(id), root: await folder('Bob'), alias: 'Bob' });
  await carol.join({ invite: await alice.invite(id), root: await folder('Carol'), alias: 'Carol' });
  await until(() => alice.live(id).roster.list().length === 3);
  const shared = alice.live(id);
  const bobHex = keys.deviceFor(await bob.secrets.device(), id).publicKey.toString('hex');
  const personOfBob = () => groups.personOf(shared.roster.list().find((m) => m.device === bobHex));
  const person = personOfBob();
  const gid = groups.saveGroup(shared.docs.index, { name: 'Team', people: ['creator', person], device: shared.device, members: shared.roster.list(), isAdmin: (d) => shared.permissions.isAdmin(d) });

  await bob.leave(id);
  await until(() => bob.live(id) === null);
  await until(() => carol.live(id).permissions.memberInvites && carol.live(id).permissions.ready);
  await bob.join({ invite: await carol.invite(id), root: await folder('Bob again'), alias: 'Bob' });
  await until(() => bob.live(id) && !bob.live(id).disabled && bob.live(id).roster.list().length === 3);
  assert.equal(shared.roster.list().length, 3, 'no second Bob');
  assert.equal(personOfBob(), person, 'the same person');
  assert.ok(groups.readGroups(shared.docs.index).find((g) => g.id === gid).people.includes(person), 'still in the group');
});
