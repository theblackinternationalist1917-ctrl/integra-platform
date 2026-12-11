'use strict';
const crypto = require('node:crypto');
const { duplexPair } = require('node:stream');
const keys = require('../src/main/collab/keys');
const { admitByAdmin } = require('../src/main/collab/admission');
const { delegation } = require('../src/main/calls/crypto');
const { CallRoom } = require('../src/main/calls/room');
const { Link } = require('../src/main/calls/link');
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const admin = keys.newSigningPair(), vault = keys.vaultIdFor(admin.publicKey), secret = crypto.randomBytes(32);
  function member(index = 0, limit = 1250000) {
    const device = keys.newSigningPair(), pair = keys.newSigningPair();
    const shared = { id: vault, epoch: 0, device, credential: admitByAdmin(vault, admin.secretKey, device.publicKey) };
    const config = { vault, epoch: 0, admin: admin.publicKey, secret, pair, cert: delegation(shared, pair), removed: [], tickets: [], limit, alias: `Member ${index}` };
    return new CallRoom(config);
  }
  return { member, admin, vault, secret };
}
async function connect(a, b) {
  const [x, y] = duplexPair(), handshake = crypto.randomBytes(64);
  x.on('close', () => y.destroy()); y.on('close', () => x.destroy());
  const left = new Link(x, b.media.pair.publicKey, handshake), right = new Link(y, a.media.pair.publicKey, handshake);
  a.attach(left); b.attach(right); await turn(); await turn(); return { left, right };
}
async function mesh(rooms) {
  for (let i = 0; i < rooms.length; i++) for (let j = 0; j < i; j++) await connect(rooms[i], rooms[j]);
  for (const room of rooms) { room.watch = rooms.filter(r => r !== room).slice(0, 6).map(r => r.id); room.announce(); }
  await turn(); await turn();
}
module.exports = { fixture, connect, mesh, turn };
