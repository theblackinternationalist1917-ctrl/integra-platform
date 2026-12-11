'use strict';
/*
 * Private conversations (collab/dms.js): only their own devices hold the key — not administrators, not the
 * members whose computers relay them — their people are fixed, rings ride inside them, and what arrives is checked.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const dms = require('../src/main/collab/dms');
const { callScope } = require('../src/main/calls/scope');

const VAULT = 'cd'.repeat(16);
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
const hex = (d) => d.publicKey.toString('hex');
// Alice created the vault (administrator); Bob has two devices; Carol is a third member.
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), bob2 = keys.newSigningPair(), carol = keys.newSigningPair();
const T_BOB = 'b0'.repeat(32), T_CAROL = 'c0'.repeat(32);
const members = [
  { device: hex(alice), creator: true, ticket: null },
  { device: hex(bob), creator: false, ticket: T_BOB },
  { device: hex(bob2), creator: false, ticket: T_BOB },
  { device: hex(carol), creator: false, ticket: T_CAROL },
];
const personOf = (d) => { const m = members.find((x) => x.device === d); return m ? (m.creator ? 'creator' : m.ticket) : null; };
const check = (before, after, author, extra = {}) => dms.validateDms(before, after, { vaultId: VAULT, author: hex(author), personOf, ...extra });
const ids = (doc) => new Set(dms.readDms(doc).map((c) => c.id));
const write = (doc, device, conv, fields) => {
  const key = dms.openKey(doc, conv, device);
  assert.ok(key, 'the writer holds the key');
  dms.chat.writeGroupMessage(doc, VAULT, device, { id: crypto.randomBytes(16).toString('hex'), groupId: conv.id, epoch: 0, key, by: 'x', groups: ids(doc), text: '', ...fields });
};
const read = (doc, device, conv) => dms.chat.readGroupChat(doc, VAULT, conv.id, () => dms.openKey(doc, conv, device));

test('a private conversation is readable by its own devices only — not the administrator or a relaying member', () => {
  const doc = new Y.Doc(), before = copy(doc);
  const id = dms.startDm(doc, { people: [T_BOB], device: carol, members });
  check(before, doc, carol);
  const conv = dms.readDms(doc).find((c) => c.id === id);
  assert.deepEqual(conv.people, [T_BOB, T_CAROL].sort());
  assert.ok(dms.openKey(doc, conv, bob) && dms.openKey(doc, conv, bob2) && dms.openKey(doc, conv, carol));
  assert.equal(dms.openKey(doc, conv, alice), null, 'administrators do not hold private keys (D9)');
  const sent = copy(doc);
  write(doc, bob, conv, { text: 'just us' });
  check(sent, doc, bob);
  assert.deepEqual(read(doc, carol, conv).map((m) => m.text), ['just us']);
  assert.deepEqual(read(doc, alice, conv), []);
  // Alice's computer relays it, and what it holds is only ciphertext.
  assert.ok(!JSON.stringify(doc.getMap('dmChat').toJSON()).includes('just us'));
  assert.equal(dms.startDm(doc, { people: [T_CAROL], device: bob2, members }), id, 'the same people share one conversation');
});

test('what arrives is checked: who starts, who writes, who is given the key, and nothing changes or goes', () => {
  const doc = new Y.Doc(), before = copy(doc);
  dms.startDm(doc, { people: [T_BOB], device: carol, members });
  assert.throws(() => check(before, doc, alice), /started by one of its people/);
  assert.throws(() => check(before, doc, carol, { locked: true }), /locked/);
  const conv = dms.readDms(doc)[0];
  const base = copy(doc);
  const forged = copy(doc);
  forged.getMap('dmKeys').set(`${conv.id}:0:${hex(alice)}:${hex(carol)}`, { box: keys.sealFor(crypto.randomBytes(32), alice.publicKey).toString('base64') });
  assert.throws(() => check(base, forged, carol), /may not be given/);
  const intruder = copy(doc), key = crypto.randomBytes(32);
  dms.chat.writeGroupMessage(intruder, VAULT, alice, { id: crypto.randomBytes(16).toString('hex'), groupId: conv.id, epoch: 0, key, text: 'hi', by: 'Alice', groups: ids(intruder) });
  assert.throws(() => check(base, intruder, alice), /may not write here/);
  const changed = copy(doc);
  changed.getMap('dms').set(conv.id, { ...conv, id: undefined, people: [T_BOB, T_CAROL, 'creator'].sort() });
  assert.throws(() => check(base, changed, carol), /Invalid private conversation|cannot be changed/);
  const gone = copy(doc);
  gone.getMap('dms').delete(conv.id);
  assert.throws(() => check(base, gone, carol), /cannot be removed/);
});

test('a new device of one of its people gets the key from whoever is online; rings ride inside, sealed', () => {
  const doc = new Y.Doc();
  const short = members.filter((m) => m.device !== hex(bob2));
  dms.startDm(doc, { people: [T_BOB], device: carol, members: short });
  const conv = dms.readDms(doc)[0];
  assert.equal(dms.openKey(doc, conv, bob2), null);
  assert.equal(dms.heal(doc, { device: alice, members }), 0, 'an outsider has nothing to hand on');
  const before = copy(doc);
  assert.equal(dms.heal(doc, { device: bob, members }), 1);
  check(before, doc, bob);
  assert.ok(dms.openKey(doc, conv, bob2));
  const call = crypto.randomBytes(16).toString('hex');
  write(doc, carol, conv, { ring: { call, until: Date.now() + 45000 } });
  write(doc, bob2, conv, { declined: call });
  assert.deepEqual(read(doc, bob, conv).map((m) => m.ring?.call || m.declined), [call, call]);
  assert.ok(!JSON.stringify(doc.getMap('dmChat').toJSON()).includes(call));
});

test('a call to people takes its secret from the conversation key, and only its people may start it', () => {
  const doc = new Y.Doc();
  const id = dms.startDm(doc, { people: [T_BOB], device: carol, members });
  const shared = (device) => ({ key: crypto.randomBytes(32), device, docs: { index: doc }, roster: { entry: (d) => members.find((m) => m.device === d) }, permissions: { isAdmin: () => device === alice } });
  const s = shared(bob);
  const one = callScope(s, `dm:${id}`), two = callScope({ ...s, device: carol }, `dm:${id}`);
  assert.deepEqual(one.secret, two.secret);
  assert.throws(() => callScope(shared(alice), `dm:${id}`), /not in this conversation/);
});
