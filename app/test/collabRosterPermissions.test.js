'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { newTicket, admitWithTicket, signMember } = require('../src/main/collab/admission');
const { validateRoots, validateLockedRoster, writeVerifiedRoster } = require('../src/main/collab/rosterPermissions');

function room() {
  const admin = keys.newSigningPair(), id = keys.vaultIdFor(admin.publicKey), known = new Map(), removed = new Set();
  const shared = { id, adminPublicKey: admin.publicKey, roster: { known,
    entry: device => known.get(device), isRevoked: device => removed.has(device) } };
  const ticket = newTicket(id, admin.secretKey);
  const add = () => {
    const device = keys.newSigningPair(), hex = device.publicKey.toString('hex');
    const cred = admitWithTicket(id, ticket, device), member = signMember(id, device, { alias: 'Member', color: 2, lastSeen: 1 });
    known.set(hex, { cred, member }); return { device, hex, cred, member };
  };
  return { shared, add, removed };
}

test('metadata roots reject unknown maps and hidden array/text structures inside map roots', () => {
  const unknown = new Y.Doc(); unknown.getMap('injected').set('data', 'junk');
  assert.throws(() => validateRoots(unknown), /Unexpected/); unknown.destroy();
  const array = new Y.Doc(); array.getArray('devices').push(['hidden']);
  const encoded = Y.encodeStateAsUpdate(array), staged = new Y.Doc(); Y.applyUpdate(staged, encoded);
  assert.throws(() => validateRoots(staged), /maps only/); array.destroy(); staged.destroy();
});

test('locked roster allows copied valid certificates and signed aliases, rejects bogus and removed identities', () => {
  const { shared, add, removed } = room(), entry = add(), doc = new Y.Doc();
  doc.getMap('devices').set(entry.hex, entry.cred); doc.getMap('members').set(entry.hex, entry.member);
  assert.doesNotThrow(() => validateLockedRoster(shared, doc));
  doc.getMap('members').set(entry.hex, { ...entry.member, alias: 'Impersonator' });
  assert.throws(() => validateLockedRoster(shared, doc), /alias/);
  doc.getMap('members').set(entry.hex, entry.member); removed.add(entry.hex);
  assert.throws(() => validateLockedRoster(shared, doc), /device/);
  assert.doesNotThrow(() => validateLockedRoster(shared, doc, { historical: true }));
  removed.clear(); doc.getMap('devices').set('f'.repeat(64), { a: '0'.repeat(128) });
  assert.throws(() => validateLockedRoster(shared, doc), /device/); doc.destroy();
});

test('locked roster enforces the per-invite device ceiling even for genuinely signed bindings', () => {
  const { shared, add } = room(), doc = new Y.Doc();
  for (let n = 0; n < 33; n++) { const entry = add(); doc.getMap('devices').set(entry.hex, entry.cred); }
  assert.throws(() => validateLockedRoster(shared, doc), /too many devices/); doc.destroy();
});

test('checkpoint roster projects private verified identities and omits revoked or tampered records', () => {
  const { shared, add, removed } = room(), valid = add(), bad = add(), gone = add();
  shared.roster.known.get(bad.hex).member.alias = 'Unsigned change'; removed.add(gone.hex);
  shared.roster.known.set('f'.repeat(64), { cred: { a: '0'.repeat(128) }, member: valid.member });
  const index = new Y.Doc(); writeVerifiedRoster(shared, index);
  assert.equal(index.getMap('devices').size, 2);
  assert.deepEqual([...index.getMap('members').keys()], [valid.hex]);
  assert.equal(index.getMap('devices').has(gone.hex), false);
  assert.doesNotThrow(() => validateLockedRoster(shared, index)); index.destroy();
});
