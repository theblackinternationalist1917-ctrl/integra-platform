'use strict';
/*
 * Removing a member, over a local HyperDHT testnet (never the public network): the others
 * move to a new key — including one who was offline at the time — the removed member's
 * edits stop arriving, old invite links stop working, and a new invite works.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const keys = require('../src/main/collab/keys');
const { newTicket, admitWithTicket } = require('../src/main/collab/admission');
const { openRotation } = require('../src/main/collab/members');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Problems a shared vault reported (the service's 'problem' event), shown when a wait times out.
const problems = [];
const services = [];
const record = (service) => { services.push(service); service.on('problem', (id, e) => /permissions are not ready/.test(e?.message) || problems.push(`${new Date().toISOString()} ${e?.stack?.split('\n').slice(0, 3).join(' | ') || e}`)); };
// Each service's permission state and, per peer, its checkpoint requests: what a stalled wait was stuck on.
const short = (h) => (h ? String(h).slice(0, 8) : h);
const states = () => services.flatMap((s, n) => [...s.open.values()].map(({ shared }) => {
  const p = shared.permissions;
  const peers = [...shared.peers].map((peer) => { const q = peer.policy; return `{authed:${peer.authed} closed:${peer.closed} remote:${short(q.remote)} want:${short(q.want)} requests:[${[...q.requests].map(short)}] deferred:[${[...q.deferred].map(short)}] provided:${q.provided.size}}`; });
  return `service ${n}: ready:${p.ready} busy:${p.busy} locked:${p.locked} hash:${short(p.hash)} cut:${short(p.cut?.index?.hash)} peers:${peers.join(' ')}`;
}));
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}\nStates:\n${(() => { try { return states().join('\n'); } catch (e) { return `(unreadable: ${e.message})`; } })()}${problems.length ? `\nShared-vault problems meanwhile (last 8):\n${problems.slice(-8).join('\n')}` : ''}`);
    await delay(60);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('remove a member: the rest move on (even one who was away), old links stop working', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-remove-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const macs = [];
  const mac = async (name) => {
    const s = await new CollabService({ dataDir: path.join(base, `${name}-userdata`), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
    macs.push(s);
    return s;
  };
  t.after(async () => { for (const m of macs) await m.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const read = (root, rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
  const folder = async (name) => { const p = path.join(base, name); await fs.mkdir(p); return p; };

  const alice = await mac('alice'), bob = await mac('bob');
  let carol = await mac('carol');
  const aRoot = await folder('A');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan\n');
  const { id, invite: oldInvite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  const bRoot = await folder('B'), cRoot = await folder('C');
  await bob.join({ invite: oldInvite, root: bRoot, alias: 'Bob' });
  // One link per person: Carol gets her own (Bob's is his — anyone joining on it counts as Bob).
  await carol.join({ invite: await alice.invite(id), root: cRoot, alias: 'Carol' });
  const unused = await alice.invite(id);
  await until(async () => (await read(bRoot, 'Plan.md')) === 'plan\n' && (await read(cRoot, 'Plan.md')) === 'plan\n');
  await until(async () => (await alice.status(id)).members.length === 3);
  await until(async () => (await bob.status(id)).members.some((m) => m.alias === 'Alice'));

  // Carol goes away; Alice removes Bob.
  await carol.close();
  const members = (await alice.status(id)).members;
  const bobEntry = members.find((m) => m.alias === 'Bob');
  assert.ok(bobEntry, `Bob is listed: ${JSON.stringify(members.map(m => ({ alias: m.alias, you: m.you, online: m.online })))}`);
  const bobDevice = bobEntry.device;
  await assert.rejects(bob.remove(id, (await bob.status(id)).members.find((m) => m.alias === 'Alice').device), /Only the person who created/);
  const result = await alice.remove(id, bobDevice);
  assert.equal(result.epoch, 1);
  await until(async () => /removed from this vault/.test((await bob.status(id)).paused || ''));
  assert.ok(!(await alice.status(id)).members.some((m) => m.alias === 'Bob'), 'Bob is no longer listed');

  // Bob's edits no longer reach Alice; Alice's no longer reach Bob.
  await fs.writeFile(path.join(bRoot, 'From Bob.md'), 'after removal\n');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan v2\n');
  await delay(2500);
  assert.equal(await read(aRoot, 'From Bob.md'), null);
  assert.equal(await read(bRoot, 'Plan.md'), 'plan\n');

  // Carol comes back on the old key and is moved on, then syncs.
  carol = await mac('carol');
  await until(async () => (await read(cRoot, 'Plan.md')) === 'plan v2\n');
  await fs.writeFile(path.join(cRoot, 'From Carol.md'), 'still here\n');
  await until(async () => (await read(aRoot, 'From Carol.md')) === 'still here\n');

  // Bob's link now gets anyone told it was withdrawn; an unused link from before the change
  // gets them nothing but "ask for a new invite"; a new link works.
  const dave = await mac('dave');
  const dRoot = await folder('D');
  await dave.join({ invite: oldInvite, root: dRoot, alias: 'Dave' });
  await until(async () => /withdrawn/.test((await dave.status(id)).paused || ''));
  assert.equal(await read(dRoot, 'Plan.md'), null);
  await dave.leave(id);
  const d2Root = await folder('D2');
  await dave.join({ invite: unused, root: d2Root, alias: 'Dave' });
  await until(async () => /new invite/.test((await dave.status(id)).paused || ''));
  assert.equal(await read(d2Root, 'Plan.md'), null);
  await dave.leave(id);
  const newInvite = await alice.invite(id);
  assert.notEqual(newInvite, oldInvite);
  const eRoot = await folder('E');
  await dave.join({ invite: newInvite, root: eRoot, alias: 'Dave' });
  await until(async () => (await read(eRoot, 'Plan.md')) === 'plan v2\n');
});

// --- what the 2026-10-02 audit showed a member could do, and now cannot ------------------------

async function pair(t, names) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-remove-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const macs = {};
  for (const name of names) macs[name] = await new CollabService({ dataDir: path.join(base, `${name}-userdata`), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
  t.after(async () => { for (const m of Object.values(macs)) await m.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const folder = async (name) => { const p = path.join(base, name); await fs.mkdir(p); return p; };
  const read = (root, rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
  return { macs, folder, read };
}

test('a device a member plants before being removed does not get the new key', async (t) => {
  const { macs: { alice, bob }, folder, read } = await pair(t, ['alice', 'bob']);
  const aRoot = await folder('A');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan\n');
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  const bRoot = await folder('B');
  await bob.join({ invite, root: bRoot, alias: 'Bob' });
  await until(async () => (await read(bRoot, 'Plan.md')) === 'plan\n');
  await until(async () => (await alice.status(id)).members.some(m => m.alias === 'Bob'));

  // Bob writes a device of his own into the members list, calling it "Alice" (the audit's first attack).
  const sybil = keys.newSigningPair();
  const sybilHex = sybil.publicKey.toString('hex');
  bob.live(id).docs.index.transact(() => {
    bob.live(id).docs.members.set(sybilHex, { alias: 'Alice', color: 0, lastSeen: Date.now() });
    bob.live(id).docs.devices.set(sybilHex, { t: 'ab'.repeat(32), ts: 'cd'.repeat(64), b: 'ef'.repeat(64) });
  }, 'local');
  // Or with a real second device on Bob's own link: listed with Bob, and removed with him.
  const extra = keys.newSigningPair();
  const extraHex = extra.publicKey.toString('hex');
  const ticket = keys.decodeInvite(invite).ticket;
  bob.live(id).remember(extra.publicKey, admitWithTicket(id, ticket, extra));
  await until(() => alice.live(id).roster.entry(extraHex));
  // A subsequent valid admission arrived; the preceding invalid row may have been
  // rejected before application or repaired before a poll could observe it.
  assert.ok(!(await alice.status(id)).members.some(m => m.device === sybilHex), 'the made-up device is not listed');
  const members = (await alice.status(id)).members;
  const bobEntry = members.find((m) => m.alias === 'Bob');
  assert.ok(bobEntry, `Bob is listed: ${JSON.stringify(members.map(m => ({ alias: m.alias, you: m.you, online: m.online })))}`);
  const bobDevice = bobEntry.device;
  assert.equal(alice.sameInvite(id, bobDevice).length, 2);
  await alice.remove(id, bobDevice);
  const rotation = alice.live(id).rotation;
  for (const device of [sybil, extra]) assert.equal(openRotation(rotation, device), null, 'no box for a device on Bob\'s link');
  assert.ok(!rotation.record.sealed[sybilHex] && !rotation.record.sealed[extraHex]);
  assert.ok(rotation.record.removed.includes(extraHex));
});

test('a member cannot hide from the members list', async (t) => {
  const { macs: { alice, mallory }, folder, read } = await pair(t, ['alice', 'mallory']);
  const aRoot = await folder('A');
  await fs.writeFile(path.join(aRoot, 'Plan.md'), 'plan\n');
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  const mRoot = await folder('M');
  await mallory.join({ invite, root: mRoot, alias: 'Mallory' });
  await until(async () => (await read(mRoot, 'Plan.md')) === 'plan\n');
  const mDevice = mallory.live(id).device.publicKey.toString('hex');
  // File sync can precede the creator receiving this device's signed admission and alias.
  await until(async () => (await alice.status(id)).members.some(m => m.device === mDevice && m.alias === 'Mallory'));
  await until(() => alice.live(id).docs.devices.has(mDevice));
  // Mallory deletes herself from the shared list (the audit's second attack).
  mallory.live(id).docs.index.transact(() => { mallory.live(id).docs.members.delete(mDevice); mallory.live(id).docs.devices.delete(mDevice); }, 'local');
  await delay(1500);
  assert.ok((await alice.status(id)).members.some((m) => m.device === mDevice && m.alias === 'Mallory'), 'Alice still lists her');
  await until(() => alice.live(id).docs.devices.has(mDevice), 5000);
});

test('a member can make invite links by default, and a link not signed by the creator or a member is refused', async (t) => {
  const { macs: { alice, bob, carol }, folder, read } = await pair(t, ['alice', 'bob', 'carol']);
  const aRoot = await folder('A');
  const { id, invite } = await alice.createShared({ root: aRoot, name: 'Team', alias: 'Alice' });
  await bob.join({ invite, root: await folder('B'), alias: 'Bob' });
  await alice.setMemberInvites(id, true);
  await until(() => bob.live(id)?.permissions.memberInvites);
  assert.equal(keys.decodeInvite(await bob.invite(id)).delegated, true, 'Bob’s code names Bob as the inviter');
  // Bob forges a link: the vault's key, with a ticket he signed himself.
  const decoded = keys.decodeInvite(invite);
  const forged = keys.encodeInvite({ ...decoded, ticket: newTicket(id, keys.newSigningPair().secretKey) });
  await assert.rejects(carol.join({ invite: forged, root: await folder('C'), alias: 'Carol' }), /not made by the vault’s creator/);
  assert.notEqual(await alice.invite(id), await alice.invite(id), 'a new link each time');
  void read;
});
