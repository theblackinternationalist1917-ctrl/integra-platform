'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const m = require('../src/main/collab/members');
const a = require('../src/main/collab/admission');

const admin = keys.newSigningPair();
const vaultId = keys.vaultIdFor(admin.publicKey);
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair();
const hex = (d) => d.publicKey.toString('hex');
const check = (cred, device, over = {}) => a.checkCredential(cred, { vaultId, adminPublicKey: admin.publicKey, device: device.publicKey, ...over });

function rotate(key = keys.newVaultKey()) {
  const rotation = m.makeRotation({ vaultId, epoch: 1, key, removed: [hex(bob)], tickets: ['ab'.repeat(32)], keep: [hex(alice), hex(bob)], adminSecretKey: admin.secretKey });
  return { key, payload: m.encodeRotation(rotation) };
}

test('members who stay open the new key; the removed one gets no box', () => {
  const { key, payload } = rotate();
  const parsed = m.readRotation(payload, admin.publicKey, vaultId);
  assert.ok(m.openRotation(parsed, alice).equals(key));
  assert.equal(m.openRotation(parsed, bob), null, 'listed as removed, even though in keep');
  assert.equal(m.openRotation(parsed, carol), null);
  assert.deepEqual(parsed.record.removed, [hex(bob)]);
  assert.deepEqual(parsed.record.tickets, ['ab'.repeat(32)]);
});

test('a key change not signed by the creator, for another vault, or of the old shape is refused', () => {
  const { payload } = rotate();
  const outer = JSON.parse(payload);
  const record = JSON.parse(Buffer.from(outer.record, 'base64'));
  record.removed = [hex(alice)];
  const tampered = Buffer.from(JSON.stringify({ ...outer, record: Buffer.from(JSON.stringify(record)).toString('base64') }));
  assert.throws(() => m.readRotation(tampered, admin.publicKey, vaultId), /not signed/);
  const mallory = keys.newSigningPair();
  assert.throws(() => m.readRotation(payload, mallory.publicKey, vaultId), /not signed/);
  assert.throws(() => m.readRotation(payload, admin.publicKey, 'cd'.repeat(16)), /Bad rotation/);
  assert.throws(() => m.readRotation(Buffer.from('nonsense'), admin.publicKey, vaultId), /Bad rotation/);
  const old = Buffer.from(JSON.stringify({ v: 1, vaultId, epoch: 1, removed: [], check: '0'.repeat(32), sealed: {} }));
  assert.throws(() => m.readRotation(m.encodeRotation({ bytes: old, sig: keys.sign(old, admin.secretKey) }), admin.publicKey, vaultId), /Bad rotation/);
});

test('a box a member adds on the side is ignored: only the creator hands out the new key', () => {
  const { payload } = rotate();
  const outer = JSON.parse(payload);
  const sneaky = Buffer.from(JSON.stringify({ ...outer, extra: { device: hex(carol), box: keys.sealFor(keys.newVaultKey(), carol.publicKey).toString('base64') } }));
  assert.equal(m.openRotation(m.readRotation(sneaky, admin.publicKey, vaultId), carol), null);
});

test('the creator admits its own device, and an invite ticket admits whoever joins with it', () => {
  const own = a.admitByAdmin(vaultId, admin.secretKey, alice.publicKey);
  assert.deepEqual(check(own, alice), { ticket: null, creator: true });
  const ticket = a.newTicket(vaultId, admin.secretKey);
  assert.equal(a.ticketValid(vaultId, admin.publicKey, ticket.seed, ticket.sig), true);
  const cred = a.admitWithTicket(vaultId, ticket, bob);
  assert.deepEqual(check(cred, bob), { ticket: cred.t, creator: false });
  // A second device on the same link is the same person: same ticket.
  assert.equal(check(a.admitWithTicket(vaultId, ticket, carol), carol).ticket, cred.t);
});

test('credentials do not transfer, cannot be forged, and do not cross vaults', () => {
  const ticket = a.newTicket(vaultId, admin.secretKey);
  const cred = a.admitWithTicket(vaultId, ticket, bob);
  assert.equal(check(cred, carol), null, 'another device presenting Bob\'s credential');
  assert.equal(check(a.admitByAdmin(vaultId, admin.secretKey, alice.publicKey), bob), null);
  const mallory = keys.newSigningPair();
  const forged = a.newTicket(vaultId, mallory.secretKey);
  assert.equal(a.ticketValid(vaultId, admin.publicKey, forged.seed, forged.sig), false);
  assert.equal(check(a.admitWithTicket(vaultId, forged, bob), bob), null, 'a ticket a member made up');
  assert.equal(check(a.admitByAdmin(vaultId, mallory.secretKey, bob.publicKey), bob), null);
  const otherVault = keys.vaultIdFor(keys.newSigningPair().publicKey);
  assert.equal(check(a.admitWithTicket(otherVault, ticket, bob), bob), null);
  for (const junk of [null, 'x', [], {}, { a: 'zz' }, { t: cred.t, ts: cred.ts }, { ...cred, extra: 1 }]) assert.equal(check(junk, bob), null);
});

test('a member entry is signed by its own device: nobody else can rename it', () => {
  const entry = a.signMember(vaultId, bob, { alias: 'Bob', color: 2, lastSeen: 5 });
  assert.deepEqual(a.readMember(vaultId, bob.publicKey, entry), { alias: 'Bob', color: 2, lastSeen: 5 });
  assert.equal(a.readMember(vaultId, bob.publicKey, { ...entry, alias: 'Alice' }), null);
  assert.equal(a.readMember(vaultId, carol.publicKey, entry), null);
  const byMallory = a.signMember(vaultId, carol, { alias: 'Bob', color: 2, lastSeen: 9 });
  assert.equal(a.readMember(vaultId, bob.publicKey, byMallory), null);
});

test('an invite holder cannot bind another device to their ticket without its signature', () => {
  const mallory = keys.newSigningPair(), nina = keys.newSigningPair();
  const ticket = a.newTicket(vaultId, admin.secretKey);
  const forged = a.admitWithTicket(vaultId, ticket, { publicKey: nina.publicKey, secretKey: mallory.secretKey });
  assert.equal(check(forged, nina), null);
  const own = a.admitWithTicket(vaultId, ticket, nina);
  const { d, ...old } = own;
  assert.equal(check(old, nina), null, 'unsigned device binding refused');
  assert.deepEqual(a.bindCredential(vaultId, old, nina), own, 'own saved credential upgrades without the ticket seed');
  assert.ok(check(a.bindCredential(vaultId, old, nina), nina));
  const another = a.admitWithTicket(vaultId, a.newTicket(vaultId, admin.secretKey), nina);
  assert.equal(check({ ...another, d }, nina), null, 'signature binds the specific ticket');
});

test('aliases remain well formed after NFC expansion, UTF-16 boundaries and Yjs serialization', () => {
  const Y = require('yjs');
  for (const alias of ['\uFB2A' + 'a'.repeat(37) + '😀', 'a'.repeat(39) + '😀', 'A\ud800B']) {
    const signed = a.signMember(vaultId, bob, { alias, color: 1, lastSeen: 10 });
    const source = new Y.Doc(), target = new Y.Doc();
    source.getMap('members').set(hex(bob), signed); Y.applyUpdate(target, Y.encodeStateAsUpdate(source));
    const shown = target.getMap('members').get(hex(bob));
    assert.equal(shown.alias, signed.alias); assert.equal(signed.alias, signed.alias.toWellFormed());
    assert.ok(signed.alias.length <= 40); assert.ok(a.readMember(vaultId, bob.publicKey, shown));
    source.destroy(); target.destroy();
  }
});

test('oversized and noncanonical self-signed aliases are refused before they enter the roster', () => {
  for (const alias of ['x'.repeat(1024 * 1024), ' Bob ', 'B\u200bob', '\ud800']) {
    const raw = { alias, color: 1, lastSeen: 10 };
    const body = Buffer.concat([Buffer.from('integra/member/v1'), Buffer.from(vaultId, 'hex'), bob.publicKey, Buffer.from(JSON.stringify([alias, 1, 10]))]);
    raw.sig = keys.sign(body, bob.secretKey).toString('hex');
    assert.equal(a.readMember(vaultId, bob.publicKey, raw), null);
  }
  const good = a.signMember(vaultId, bob, { alias: 'Bob', color: 1, lastSeen: 10 });
  assert.equal(a.readMember(vaultId, bob.publicKey, { ...good, extra: 'x'.repeat(2048) }), null);
});
