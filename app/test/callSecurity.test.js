'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../src/main/collab/keys');
const { MediaCrypto, verifyDelegation } = require('../src/main/calls/crypto');
const { fixture, connect, mesh, turn } = require('./callFixtures');

test('media is encrypted, signed, destination-bound, and cannot be decrypted with a rotated key', () => {
  const source = new MediaCrypto(keys.newSigningPair()), target = keys.newSigningPair().publicKey.toString('hex');
  const original = Buffer.from('private audio frame'), frame = source.encrypt('audio', [target], original), key = Buffer.from(source.key);
  assert.equal(frame.body.includes(original), false); assert.equal(MediaCrypto.verify(frame.h, frame.body), true);
  assert.deepEqual(MediaCrypto.decrypt(frame.h, frame.body, key), original);
  assert.equal(MediaCrypto.verify({ ...frame.h, targets: [keys.newSigningPair().publicKey.toString('hex')] }, frame.body), false);
  const corrupt = Buffer.from(frame.body); corrupt[100 % corrupt.length] ^= 1; assert.equal(MediaCrypto.verify(frame.h, corrupt), false);
  source.rotate(); assert.throws(() => MediaCrypto.decrypt(frame.h, frame.body, source.key)); source.destroy();
});
test('call delegation rejects outsiders, other vaults, epochs and revoked members', () => {
  const r = fixture(), a = r.member(); const { config } = a;
  assert.ok(verifyDelegation(config.cert, a.media.pair.publicKey, config));
  assert.equal(verifyDelegation(config.cert, keys.newSigningPair().publicKey, config), false);
  for (const change of [{ vault: '0'.repeat(32) }, { epoch: 1 }, { removed: [config.cert.device] }]) {
    assert.equal(verifyDelegation(config.cert, a.media.pair.publicKey, { ...config, ...change }), false);
  }
  a.close();
});
test('three peers forward authentic media, suppress replay and rotate on departure', async t => {
  const f = fixture(), rooms = [f.member(0), f.member(1), f.member(2)]; t.after(() => rooms.forEach(r => r.close()));
  await mesh(rooms); const [a, b, c] = rooms;
  assert.ok(rooms.every(r => r.ready()));
  const received = []; c.on('media', frame => received.push(frame));
  const frame = a.media.encrypt('audio', [b.id, c.id], Buffer.from('hello'));
  a.sendMedia(a.links.get(b.id), 'forward', frame.h, frame.body); await turn(); await turn();
  assert.equal(received.length, 1); assert.equal(received[0].data.toString(), 'hello'); assert.ok(b.forwarded > 0);
  a.sendMedia(a.links.get(b.id), 'forward', frame.h, frame.body); await turn(); assert.equal(received.length, 1);
  const old = a.media.generation; b.close(); await turn(); await turn(); assert.notEqual(a.media.generation, old);
  assert.equal(a.links.size, 1); assert.equal(c.links.size, 1);
});
test('unmatched call secrets cannot authenticate even with a valid vault credential', async t => {
  const f = fixture(), a = f.member(0), b = f.member(1); t.after(() => { a.close(); b.close(); });
  b.config.secret = Buffer.alloc(32); await connect(a, b); await turn(); assert.equal(a.links.size, 0); assert.equal(b.links.size, 0);
});
test('a courier cannot impersonate a sender or create multi-hop forwarding loops', async t => {
  const f = fixture(), rooms = [f.member(0), f.member(1), f.member(2)]; t.after(() => rooms.forEach(r => r.close())); await mesh(rooms);
  const [a, b, c] = rooms, frame = a.media.encrypt('audio', [c.id], Buffer.from('hello'));
  b.sendMedia(b.links.get(c.id), 'forward', frame.h, frame.body); await turn(); await turn(); assert.equal(c.links.has(b.id), false);
});
