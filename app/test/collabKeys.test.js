'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const { newTicket } = require('../src/main/collab/admission');

const admin = keys.newSigningPair();
const vaultId = keys.vaultIdFor(admin.publicKey);
const ticket = () => newTicket(vaultId, admin.secretKey);
const invite = () => keys.encodeInvite({ key: keys.newVaultKey(), epoch: 3, adminPublicKey: admin.publicKey, ticket: ticket(), name: 'Reading group' });

test('an invite is one bare line, and reads back from it or from an older link', () => {
  const key = keys.newVaultKey();
  const t = ticket();
  const code = keys.encodeInvite({ key, epoch: 7, adminPublicKey: admin.publicKey, ticket: t, name: 'Reading group' });
  assert.match(code, /^[A-Za-z0-9_-]+$/, 'only the code: no scheme, no slashes, no spaces');
  const link = `integra://join/${code}`; // as invites were written before 2026-10-13
  for (const form of [code, `  ${code} \n`, link, `  ${link}/ \n`]) {
    const got = keys.decodeInvite(form);
    assert.equal(got.epoch, 7);
    assert.ok(got.key.equals(key));
    assert.ok(got.adminPublicKey.equals(admin.publicKey));
    assert.equal(got.name, 'Reading group');
    assert.equal(got.vaultId, keys.vaultIdFor(admin.publicKey));
    assert.ok(got.ticket.seed.equals(t.seed) && got.ticket.sig.equals(t.sig));
  }
});

test('cut-off, mistyped, foreign and newer invites are refused with a reason', () => {
  const code = invite();
  assert.throws(() => keys.decodeInvite(code.slice(0, -10)), /incomplete/);
  const typo = code.slice(0, 20) + (code[20] === 'A' ? 'B' : 'A') + code.slice(21);
  assert.throws(() => keys.decodeInvite(typo), /incomplete or mistyped/);
  for (const bad of ['', 'hello world', 'https://example.com/join/abc', '<script>', 'a'.repeat(700), null, 42]) {
    assert.throws(() => keys.decodeInvite(bad), /not an Integra invite|incomplete/);
  }
  // A well-formed future version, with a valid checksum, says to update; an older one, to ask again.
  const sodium = require('sodium-native');
  const raw = Buffer.from(code, 'base64url');
  const versioned = (v) => {
    const body = Buffer.from(raw.subarray(0, raw.length - 4)); body[0] = v;
    const full = Buffer.alloc(16); sodium.crypto_generichash(full, body);
    return Buffer.concat([body, full.subarray(0, 4)]).toString('base64url');
  };
  // Versions 4 and 5 are now the member's (delegated, purpose) invites — see collabInviteDelegated.test.js — so the
  // unknown-future-version case starts at 6.
  assert.throws(() => keys.decodeInvite(versioned(6)), /newer Integra/);
  assert.throws(() => keys.decodeInvite(versioned(2)), /earlier Integra/);
  assert.throws(() => keys.decodeInvite(versioned(1)), /earlier Integra/);
});

test('names lose control and direction characters and stay bounded', () => {
  assert.equal(keys.cleanName('  Sam\u202e\u0000  Lee \n'), 'Sam Lee');
  assert.equal(keys.cleanName('x'.repeat(100)).length, 40);
  assert.throws(() => keys.cleanAlias('\u200b \u202e'), /Choose a name/);
  const link = keys.encodeInvite({ key: keys.newVaultKey(), epoch: 0, adminPublicKey: admin.publicKey, ticket: ticket(), name: 'Evil\u202egnp.exe' });
  assert.equal(keys.decodeInvite(link).name, 'Evilgnp.exe');
});

test('a connection proof binds the key, the handshake and the device', () => {
  const key = keys.newVaultKey(), other = keys.newVaultKey();
  const hh = Buffer.alloc(64, 1), hh2 = Buffer.alloc(64, 2);
  const device = keys.newSigningPair().publicKey, device2 = keys.newSigningPair().publicKey;
  const proof = keys.proofFor(key, hh, device);
  assert.equal(keys.proofMatches(key, hh, device, proof), true);
  assert.equal(keys.proofMatches(other, hh, device, proof), false, 'wrong key');
  assert.equal(keys.proofMatches(key, hh2, device, proof), false, 'replayed on another connection');
  assert.equal(keys.proofMatches(key, hh, device2, proof), false, 'reflected by another device');
  assert.equal(keys.proofMatches(key, hh, device, Buffer.alloc(3)), false);
  assert.equal(keys.proofMatches(key, hh, device, 'nope'), false);
});

test('topics differ per key and reveal nothing of the vault id', () => {
  const a = keys.newVaultKey(), b = keys.newVaultKey();
  assert.equal(keys.topicFor(a).length, 32);
  assert.ok(!keys.topicFor(a).equals(keys.topicFor(b)));
  assert.match(keys.vaultIdFor(admin.publicKey), /^[0-9a-f]{32}$/);
});

test('a sealed key opens only on its device; signatures verify only for their key', () => {
  const alice = keys.newSigningPair(), bob = keys.newSigningPair();
  const secret = keys.newVaultKey();
  const box = keys.sealFor(secret, alice.publicKey);
  assert.ok(keys.openSealed(box, alice).equals(secret));
  assert.equal(keys.openSealed(box, bob), null);
  assert.equal(keys.openSealed(Buffer.alloc(10), alice), null);
  const message = Buffer.from('rotate');
  const signature = keys.sign(message, admin.secretKey);
  assert.equal(keys.verify(signature, message, admin.publicKey), true);
  assert.equal(keys.verify(signature, Buffer.from('rotatE'), admin.publicKey), false);
  assert.equal(keys.verify(signature, message, alice.publicKey), false);
  assert.equal(keys.verify(Buffer.alloc(2), message, admin.publicKey), false);
});
