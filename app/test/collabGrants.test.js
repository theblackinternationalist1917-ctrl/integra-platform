'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const g = require('../src/main/collab/grants');

const admin = keys.newSigningPair();
const vaultId = keys.vaultIdFor(admin.publicKey);
const alice = keys.newSigningPair(), mallory = keys.newSigningPair();
const aliceId = keys.deviceFor(alice, vaultId).publicKey.toString('hex');
const NOW = 1793385000;
const FIELDS = { kind: 'invite', limit: 3, notAfter: NOW + 86400, generation: 7 };
const make = (fields = FIELDS, signer = alice) => g.sign(vaultId, aliceId, fields, signer.secretKey);

test('a grant round-trips through its code and keeps every field', () => {
  const grant = make();
  assert.deepEqual(g.verify(grant, { vaultId, publicKey: alice.publicKey, now: NOW }), { v: 1, vault: vaultId, device: aliceId, ...FIELDS });
  const code = g.encode(grant);
  assert.equal(typeof code, 'string');
  assert.ok(!code.includes('{'), 'the code is one opaque line');
  assert.deepEqual(g.decode(code), grant);
  assert.deepEqual(g.verify(g.decode(code), { vaultId, publicKey: alice.publicKey, now: NOW }), { v: 1, vault: vaultId, device: aliceId, ...FIELDS });
  assert.equal(g.cleanGrant({ ...grant, extra: 'dropped' }).extra, undefined);
  assert.equal(g.expired(grant, NOW), false);
});

test('a tampered byte is refused, in the code and in the signed fields alike', () => {
  const grant = make();
  const code = g.encode(grant);
  const flipped = `${code.slice(0, 10)}${code[10] === 'A' ? 'B' : 'A'}${code.slice(11)}`;
  assert.throws(() => g.decode(flipped), /incomplete or mistyped/);
  assert.throws(() => g.decode(code.slice(0, -6)), /incomplete or mistyped/);
  // Re-encoding an edited field is a different message: the signature no longer covers it.
  const edited = { ...grant, limit: 9 };
  assert.equal(g.verify(edited, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify(g.decode(g.encode(edited)), { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  const sigEdited = `${grant.sig.slice(0, 8)}${grant.sig[8] === 'a' ? 'b' : 'a'}${grant.sig.slice(9)}`;
  assert.equal(g.verify({ ...grant, sig: sigEdited }, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
});

test('a grant is refused for another vault or another signer', () => {
  const grant = make();
  assert.equal(g.verify(grant, { vaultId: 'cd'.repeat(16), publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify(grant, { vaultId, publicKey: mallory.publicKey, now: NOW }), null);
  // A grant Alice made for her own device cannot be relabelled onto another device.
  assert.equal(g.verify({ ...grant, device: keys.deviceFor(mallory, vaultId).publicKey.toString('hex') }, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  // A record whose vault or device is not a 32-byte hex value is refused before any key is used.
  assert.equal(g.verify({ ...grant, vault: vaultId.slice(0, 31) }, { vaultId: vaultId.slice(0, 31), publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify({ ...grant, device: aliceId.slice(0, 63) }, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify({ ...grant, v: 2 }, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
});

test('an expired grant is refused, and expiry is independent of the signature', () => {
  const grant = make({ ...FIELDS, notAfter: NOW });
  assert.equal(g.verify(grant, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify(grant, { vaultId, publicKey: alice.publicKey, now: NOW - 1 }).kind, 'invite');
  assert.equal(g.expired(grant, NOW), true);
  assert.equal(g.expired(g.cleanGrant({ ...grant, notAfter: NOW + 60 }), NOW), false);
});

test('an unknown kind is never signed, and a hand-made one never verifies', () => {
  assert.throws(() => make({ ...FIELDS, kind: 'superuser' }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, kind: 'invite ' }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, kind: undefined }), /Invalid invite grant/);
  const forged = { v: 1, vault: vaultId, device: aliceId, kind: 'superuser', limit: 3, notAfter: NOW + 86400, generation: 7, sig: '0'.repeat(128) };
  assert.equal(g.verify(forged, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  assert.equal(g.verify({ ...make(), kind: 'superuser' }, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  for (const kind of g.KINDS) {
    assert.equal(g.verify(make({ ...FIELDS, kind }), { vaultId, publicKey: alice.publicKey, now: NOW }).kind, kind);
  }
});

test('an oversized or malformed grant is refused before anything is read out of it', () => {
  assert.throws(() => g.decode('a'.repeat(g.MAX_CODE + 1)), /not an Integra invite grant/);
  assert.throws(() => g.decode('not base64!!'), /not an Integra invite grant/);
  assert.throws(() => g.decode(''), /not an Integra invite grant/);
  assert.throws(() => g.decode('AAAA'), /not an Integra invite grant/);
  assert.throws(() => g.decode(Buffer.from('x'.repeat(64)).toString('base64url')), /incomplete or mistyped|not an Integra invite grant/);
  assert.throws(() => make({ ...FIELDS, limit: g.MAX_LIMIT + 1 }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, limit: 0 }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, generation: g.MAX_GENERATION + 1 }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, notAfter: g.MAX_NOT_AFTER + 1 }), /Invalid invite grant/);
  assert.throws(() => make({ ...FIELDS, limit: 2.5 }), /Invalid invite grant/);
  assert.throws(() => g.sign('not-a-vault', aliceId, FIELDS, alice.secretKey), /Invalid invite grant/);
  // Unknown fields are refused on the way in, and never survive a round trip.
  const padded = { ...make(), extra: 'x'.repeat(500) };
  assert.equal(g.verify(padded, { vaultId, publicKey: alice.publicKey, now: NOW }), null);
  assert.ok(g.encode(padded).length <= g.MAX_CODE, 'a padded grant encodes without its unknown field');
  assert.equal(Object.hasOwn(g.decode(g.encode(padded)), 'extra'), false);
});
