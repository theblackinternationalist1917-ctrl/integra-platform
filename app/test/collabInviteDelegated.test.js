'use strict';
/*
 * The member's invite code (`keys.encodeDelegatedInvite`): the fields of an invite, plus the
 * inviting device (`via`) and the generation of the grant it used. T1.4's code half — the wire
 * shape and its version negotiation, before any service path consumes it.
 *
 * What these tests pin, in the lane's terms:
 *   1. round trip — every field back, byte for byte;
 *   2. the version byte is DELEGATED_VERSION, above the current VERSION, so an app that knows only
 *      VERSION hits the reader's own "from a newer Integra" refusal instead of mis-reading the body;
 *   3. both directions of that refusal, with the checksum recomputed so the *version* gate is what
 *      throws (a bumped byte with a stale checksum only proves the checksum);
 *   4. a v3 invite still reads exactly as before, and carries no `delegated` field;
 *   5. tampering, truncation and malformed inputs are refused.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const sodium = require('sodium-native');
const keys = require('../src/main/collab/keys');

const via = (byte = 0xab) => Buffer.alloc(32, byte).toString('hex');
const ticket = { seed: Buffer.alloc(32, 9), sig: Buffer.alloc(64, 4) };
const admin = () => keys.newSigningPair().publicKey;

const delegated = (over = {}) => keys.encodeDelegatedInvite({
  key: keys.newVaultKey(), epoch: 3, adminPublicKey: admin(), ticket,
  name: 'Field notes', via: via(), generation: 5, ...over,
});

/** The same code with one body byte rewritten and its checksum recomputed — so only that byte differs. */
function reversion(code, version) {
  const raw = Buffer.from(code, 'base64url');
  const body = Buffer.from(raw.subarray(0, raw.length - 4));
  body[0] = version;
  const check = Buffer.alloc(16);
  sodium.crypto_generichash(check, body);
  return Buffer.concat([body, check.subarray(0, 4)]).toString('base64url');
}

test('a delegated invite round-trips: every field comes back', () => {
  const key = keys.newVaultKey();
  const adminPublicKey = admin();
  const code = keys.encodeDelegatedInvite({ key, epoch: 7, adminPublicKey, ticket, name: 'Field notes', via: via(3), generation: 42 });
  const read = keys.decodeInvite(code);
  assert.equal(read.delegated, true);
  assert.equal(read.epoch, 7);
  assert.equal(read.via, via(3));
  assert.equal(read.generation, 42);
  assert.equal(read.name, 'Field notes');
  assert.equal(read.vaultId, keys.vaultIdFor(adminPublicKey));
  assert.deepEqual(read.key, key);
  assert.deepEqual(read.adminPublicKey, adminPublicKey);
  assert.deepEqual(read.ticket.seed, ticket.seed);
  assert.deepEqual(read.ticket.sig, ticket.sig);
});

test('the code carries DELEGATED_VERSION, above the version an older app knows', () => {
  const body = Buffer.from(delegated(), 'base64url');
  assert.equal(body[0], keys.DELEGATED_VERSION);
  assert.equal(keys.VERSION, 3); // pinned: what an app that has not been updated reads
  assert.ok(keys.DELEGATED_VERSION > keys.VERSION);
});

test('a version the reader does not know is refused in words, not mis-read', () => {
  assert.throws(() => keys.decodeInvite(reversion(delegated(), keys.PURPOSE_VERSION + 1)), /newer Integra/);
  assert.throws(() => keys.decodeInvite(reversion(delegated(), keys.VERSION - 1)), /earlier Integra/);
});

test('a v3 invite still reads as it did, with no delegated fields', () => {
  const code = keys.encodeInvite({ key: keys.newVaultKey(), epoch: 1, adminPublicKey: admin(), ticket, name: 'Shared vault' });
  const read = keys.decodeInvite(code);
  assert.equal(read.epoch, 1);
  assert.equal(read.name, 'Shared vault');
  assert.equal(read.delegated, undefined);
  assert.equal(read.via, undefined);
  assert.equal(read.generation, undefined);
});

test('a tampered or truncated delegated code is refused', () => {
  const code = delegated();
  const raw = Buffer.from(code, 'base64url');
  raw[raw.length - 6] ^= 0x01;
  assert.throws(() => keys.decodeInvite(raw.toString('base64url')), /mistyped|incomplete/);
  assert.throws(() => keys.decodeInvite(code.slice(0, code.length - 8)), /mistyped|incomplete/);
  assert.throws(() => keys.decodeInvite(code + 'AAAA'), /mistyped|incomplete|not an Integra invite/);
});

test('a malformed via or generation is refused at the writer', () => {
  assert.throws(() => delegated({ via: 'ab' }), /not an Integra invite/);
  assert.throws(() => delegated({ via: via().toUpperCase() }), /not an Integra invite/);
  assert.throws(() => delegated({ generation: -1 }), /not an Integra invite/);
  assert.throws(() => delegated({ generation: 2 ** 32 }), /not an Integra invite/);
  assert.throws(() => delegated({ generation: 1.5 }), /not an Integra invite/);
});
