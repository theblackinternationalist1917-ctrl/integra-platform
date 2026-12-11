'use strict';
/*
 * Groups and their own chats (collab/groups.js, collab/groupChat.js): who may change a group,
 * that only a group's devices (and administrators) can read its chat, that a group's key reaches
 * its devices from whoever holds it, and that taking someone out keeps them out of what follows.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const groups = require('../src/main/collab/groups');
const groupChat = require('../src/main/collab/groupChat');

const VAULT = 'ab'.repeat(16);
const id = () => crypto.randomBytes(16).toString('hex');
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
const hex = (d) => d.publicKey.toString('hex');

// Alice created the vault (an administrator); Bob and Carol joined on their own links; Bob has two devices.
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), bob2 = keys.newSigningPair(), carol = keys.newSigningPair();
const T_BOB = 'b0'.repeat(32), T_CAROL = 'c0'.repeat(32);
const members = [
  { device: hex(alice), creator: true, ticket: null },
  { device: hex(bob), creator: false, ticket: T_BOB },
  { device: hex(bob2), creator: false, ticket: T_BOB },
  { device: hex(carol), creator: false, ticket: T_CAROL },
];
const isAdmin = (d) => d === hex(alice);
const groupIds = (doc) => new Set(groups.readGroups(doc).map((g) => g.id));
let clock = Date.now() - 10 ** 7;
const say = (doc, device, group, text) => {
  const key = groups.openKey(doc, group, group.epoch, device);
  assert.ok(key, 'the writer holds the group key');
  groupChat.writeGroupMessage(doc, VAULT, device, { id: id(), groupId: group.id, epoch: group.epoch, key, text, by: 'x', groups: groupIds(doc), at: clock += 1000 });
};
const read = (doc, device, group) => groupChat.readGroupChat(doc, VAULT, group.id, (e) => groups.openKey(doc, group, e, device)).map((m) => m.text);

test('only an administrator makes or changes a group, and nothing changes in lockdown', () => {
  const doc = new Y.Doc(), before = copy(doc);
  groups.saveGroup(doc, { name: 'Team A', people: [T_BOB], device: alice, members, isAdmin });
  groups.validateGroups(before, doc, { author: hex(alice), isAdmin: true });
  assert.throws(() => groups.validateGroups(before, doc, { author: hex(bob), isAdmin: false }), /Only the creator or an administrator/);
  assert.throws(() => groups.validateGroups(before, doc, { author: hex(alice), isAdmin: true, locked: true }), /locked/);
  const [g] = groups.readGroups(doc);
  assert.deepEqual(g.people, [T_BOB]);
  assert.equal(g.name, 'Team A');
});

test('a group’s chat is readable by its people and administrators only, and what arrives is checked', () => {
  const doc = new Y.Doc();
  groups.saveGroup(doc, { name: 'Team A', people: [T_BOB], device: alice, members, isAdmin });
  const [g] = groups.readGroups(doc);
  // Alice (administrator) and both of Bob's devices got the key; Carol did not.
  assert.ok(groups.openKey(doc, g, 0, alice) && groups.openKey(doc, g, 0, bob) && groups.openKey(doc, g, 0, bob2));
  assert.equal(groups.openKey(doc, g, 0, carol), null);

  const before = copy(doc);
  say(doc, bob, g, 'just us');
  groupChat.validateGroupChat(before, doc, { vaultId: VAULT, groups: groupIds(doc) });
  assert.deepEqual(read(doc, bob2, g), ['just us']);
  assert.deepEqual(read(doc, alice, g), ['just us']);
  assert.deepEqual(read(doc, carol, g), [], 'Carol relays it but cannot read it');
  assert.ok(!JSON.stringify(doc.getMap('groupChat').toJSON()).includes('just us'), 'the words are not in the index in the clear');

  // A message cannot be altered, or attributed to another device.
  const [mid] = doc.getMap('groupChat').keys();
  const changed = copy(doc);
  changed.getMap('groupChat').set(mid, { ...changed.getMap('groupChat').get(mid), at: 5 });
  assert.throws(() => groupChat.validateGroupChat(doc, changed, { vaultId: VAULT, groups: groupIds(doc) }), /cannot be changed/);
  const forged = copy(doc), fid = id();
  forged.getMap('groupChat').set(fid, { ...doc.getMap('groupChat').get(mid), from: hex(carol) });
  assert.throws(() => groupChat.validateGroupChat(doc, forged, { vaultId: VAULT, groups: groupIds(doc) }), /Invalid group message/);
  // Nor removed by a member, unless to make room in a full chat.
  const removed = copy(doc);
  removed.getMap('groupChat').delete(mid);
  assert.throws(() => groupChat.validateGroupChat(doc, removed, { vaultId: VAULT, groups: groupIds(doc) }), /make room/);
  groupChat.validateGroupChat(doc, removed, { vaultId: VAULT, groups: groupIds(doc), isAdmin: true });
});

test('a key is handed on by its giver only, never changed, and reaches a device that lacked it', () => {
  const doc = new Y.Doc();
  groups.saveGroup(doc, { name: 'Team A', people: [T_BOB, T_CAROL], device: alice, members: members.filter((m) => m.device !== hex(carol)), isAdmin });
  const [g] = groups.readGroups(doc);
  assert.equal(groups.openKey(doc, g, 0, carol), null, 'Carol was not on Alice’s list yet');

  // Bob's computer hands it on: allowed as Bob, refused as anyone else.
  const before = copy(doc);
  assert.equal(groups.heal(doc, { device: bob, members, isAdmin }), 1);
  groups.validateGroups(before, doc, { author: hex(bob) });
  assert.throws(() => groups.validateGroups(before, doc, { author: hex(carol) }), /only by its giver/);
  assert.ok(groups.openKey(doc, g, 0, carol));
  assert.equal(groups.heal(doc, { device: bob2, members, isAdmin }), 0, 'nothing more to do');

  const box = [...doc.getMap('groupKeys').keys()].find((k) => k.includes(hex(carol)));
  const swapped = copy(doc);
  swapped.getMap('groupKeys').set(box, { box: Buffer.alloc(80).toString('base64') });
  assert.throws(() => groups.validateGroups(doc, swapped, { author: hex(bob) }), /cannot be changed/);
  const taken = copy(doc);
  taken.getMap('groupKeys').delete(box);
  assert.throws(() => groups.validateGroups(doc, taken, { author: hex(bob) }), /take a group key away/);

  // A key that does not match the group's check value opens nothing.
  const fake = copy(doc), dave = keys.newSigningPair();
  fake.getMap('groupKeys').set(`${g.id}:0:${hex(dave)}:${hex(bob)}`, { box: keys.sealFor(crypto.randomBytes(32), dave.publicKey).toString('base64') });
  assert.equal(groups.openKey(fake, g, 0, dave), null);
});

test('taking someone out of a group starts a new key they do not get; the old messages stay', () => {
  const doc = new Y.Doc();
  const gid = groups.saveGroup(doc, { name: 'Team A', people: [T_BOB, T_CAROL], device: alice, members, isAdmin });
  let [g] = groups.readGroups(doc);
  say(doc, carol, g, 'before');
  const before = copy(doc);
  groups.saveGroup(doc, { id: gid, name: 'Team A', people: [T_BOB], device: alice, members, isAdmin });
  groups.validateGroups(before, doc, { author: hex(alice), isAdmin: true });
  [g] = groups.readGroups(doc);
  assert.equal(g.epoch, 1);
  assert.equal(groups.openKey(doc, g, 1, carol), null, 'Carol has no new key');
  assert.ok(groups.openKey(doc, g, 1, bob) && groups.openKey(doc, g, 1, bob2));
  say(doc, bob, g, 'after');
  assert.deepEqual(read(doc, bob, g), ['before', 'after']);
  assert.deepEqual(read(doc, carol, g), ['before']);

  // Renaming or adding people keeps the key.
  groups.saveGroup(doc, { id: gid, name: 'Team Alpha', people: [T_BOB, T_CAROL], device: alice, members, isAdmin });
  [g] = groups.readGroups(doc);
  assert.equal(g.epoch, 1);
  assert.equal(g.name, 'Team Alpha');
  assert.ok(groups.openKey(doc, g, 1, carol), 'added back: given the current key');
});

test('deleting a group takes its keys and chat with it, in one administrator change', () => {
  const doc = new Y.Doc();
  const gid = groups.saveGroup(doc, { name: 'Team A', people: [T_BOB], device: alice, members, isAdmin });
  say(doc, bob, groups.readGroups(doc)[0], 'hello');
  const before = copy(doc);
  groups.deleteGroup(doc, gid, groupChat.deleteGroupChat);
  assert.equal(doc.getMap('groups').size + doc.getMap('groupKeys').size + doc.getMap('groupChat').size, 0);
  groups.validateGroups(before, doc, { author: hex(alice), isAdmin: true });
  groupChat.validateGroupChat(before, doc, { vaultId: VAULT, groups: groupIds(doc), isAdmin: true });
  assert.throws(() => groups.validateGroups(before, doc, { author: hex(bob) }), /Only the creator or an administrator/);
});

test('a full group chat turns over: the writer removes that group’s oldest, and others take it', () => {
  const doc = new Y.Doc();
  groups.saveGroup(doc, { name: 'A', people: [T_BOB], device: alice, members, isAdmin });
  groups.saveGroup(doc, { name: 'B', people: [T_CAROL], device: alice, members, isAdmin });
  const [a, b] = groups.readGroups(doc);
  say(doc, carol, b, 'in B');
  for (let i = 0; i < groupChat.MAX_MESSAGES; i += 1) say(doc, bob, a, `m${i}`);
  const before = copy(doc);
  say(doc, bob, a, 'one more');
  groupChat.validateGroupChat(before, doc, { vaultId: VAULT, groups: groupIds(doc) });
  const texts = read(doc, bob, a);
  assert.equal(texts.length, groupChat.MAX_MESSAGES);
  assert.equal(texts[0], 'm1');
  assert.deepEqual(read(doc, carol, b), ['in B'], 'another group’s messages are untouched');
});

// --- between computers ------------------------------------------------------------------------------

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(60);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a group made on one computer is read by its members’ computers only, and its key heals', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-groups-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const macs = [];
  const mac = async (name) => {
    const s = await new CollabService({ dataDir: path.join(base, `${name}-userdata`), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start();
    macs.push(s);
    return s;
  };
  t.after(async () => { for (const m of macs) await m.close().catch(() => {}); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const folder = async (name) => { const p = path.join(base, name); await fs.mkdir(p); return p; };

  const A = await mac('alice'), B = await mac('bob'), C = await mac('carol');
  const { id, invite } = await A.createShared({ root: await folder('A'), name: 'Team', alias: 'Alice' });
  await B.join({ invite, root: await folder('B'), alias: 'Bob' });
  await C.join({ invite: await A.invite(id), root: await folder('C'), alias: 'Carol' });
  await until(async () => (await A.status(id)).members.length === 3 && (await B.status(id)).members.length === 3);
  await until(() => [A, B, C].every((s) => s.live(id).permissions.ready));
  const ctx = (s) => ({ device: s.live(id).device, members: s.live(id).roster.list(), isAdmin: (d) => s.live(id).permissions.isAdmin(d) });
  const bobTicket = A.live(id).roster.list().find((m) => m.device === B.live(id).device.publicKey.toString('hex')).ticket;

  // Alice makes a group of Bob, but signs before her list has Bob's device (say he joined while she
  // was away): the group reaches everyone, and Bob's key is handed on by her computer's healer.
  const gid = groups.saveGroup(A.live(id).docs.index, { name: 'Bob and me', people: [bobTicket], ...ctx(A), members: [] });
  const groupOn = (s) => groups.readGroups(s.live(id).docs.index).find((g) => g.id === gid);
  await until(() => groupOn(B) && groupOn(C));
  assert.equal(groups.openKey(B.live(id).docs.index, groupOn(B), 0, B.live(id).device), null);
  groups.heal(A.live(id).docs.index, ctx(A));
  await until(() => groups.openKey(B.live(id).docs.index, groupOn(B), 0, B.live(id).device));

  // Bob writes; Alice reads it, Carol's computer holds it but cannot.
  const index = B.live(id).docs.index, g = groupOn(B);
  groupChat.writeGroupMessage(index, id, B.live(id).device, { id: crypto.randomBytes(16).toString('hex'), groupId: gid, epoch: 0,
    key: groups.openKey(index, g, 0, B.live(id).device), text: 'between us', by: 'Bob', groups: groupIds(index) });
  const readOn = (s) => groupChat.readGroupChat(s.live(id).docs.index, id, gid, (e) => groups.openKey(s.live(id).docs.index, groupOn(s), e, s.live(id).device)).map((m) => m.text);
  await until(() => readOn(A).length === 1);
  assert.deepEqual(readOn(A), ['between us']);
  await until(() => C.live(id).docs.index.getMap('groupChat').size === 1);
  assert.deepEqual(readOn(C), []);

  // Carol is not an administrator: her computer's attempt to rename the group is refused by the others.
  const before = groupOn(A).name;
  C.live(id).docs.index.getMap('groups').set(gid, { ...C.live(id).docs.index.getMap('groups').get(gid), name: 'Mine now' });
  await delay(2000);
  assert.equal(groupOn(A).name, before);
});
