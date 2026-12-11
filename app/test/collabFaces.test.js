'use strict';
/*
 * Members' pictures (collab/faces.js): signed by their own device, checked as they arrive, changed as
 * often as a member likes but never set back to an older one, frozen in lockdown — and passed
 * between two "computers" over a real HyperDHT (a local testnet on 127.0.0.1).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const createTestnet = require('hyperdht/testnet');
const keys = require('../src/main/collab/keys');
const faces = require('../src/main/collab/faces');
const { createRegistry } = require('../src/main/collab/registry');
const { CollabService } = require('../src/main/collab/service');

const VAULT = 'ab'.repeat(16);
const device = () => keys.newSigningPair();
const hex = (d) => d.publicKey.toString('hex');
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
/** A picture's bytes as faces.js recognises them (only the kind is checked there; the window decodes). */
const picture = (fill = 1) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(40, fill)]).toString('base64');
const members = (...ds) => (d) => ds.some((x) => hex(x) === d);

test('only pictures in the kinds and size the window makes are taken', () => {
  assert.ok(faces.pictureBytes(picture()));
  assert.ok(faces.pictureBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64')), 'JPEG');
  assert.ok(faces.pictureBytes(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]).toString('base64')), 'PNG');
  assert.equal(faces.pictureBytes(Buffer.from('<svg onload="x()"/>').toString('base64')), null, 'not an SVG');
  assert.equal(faces.pictureBytes('not base64!'), null);
  assert.equal(faces.pictureBytes(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(faces.MAX_BYTES)]).toString('base64')), null, 'too large');
});

test('a picture reads back as its device signed it; one signed by anyone else, or for another vault, does not', () => {
  const doc = new Y.Doc(), alice = device(), mallory = device();
  const before = copy(doc);
  assert.equal(faces.writeFace(doc, VAULT, alice, picture()), true);
  faces.validateFaces(before, doc, { vaultId: VAULT, admitted: members(alice) });
  assert.equal(faces.readFaces(doc, VAULT).get(hex(alice)), picture());

  // Mallory signs a picture with her own key and puts it under Alice's device: refused, never shown.
  const forged = copy(doc);
  forged.getMap('faces').set(hex(alice), faces.signFace(VAULT, mallory, { face: picture(2), at: Date.now() + 1000 }));
  assert.throws(() => faces.validateFaces(doc, forged, { vaultId: VAULT, admitted: members(alice, mallory) }), /Invalid member picture/);
  assert.equal(faces.readFaces(forged, VAULT).has(hex(alice)), false);

  // Signed for another vault: refused too.
  const elsewhere = copy(doc);
  elsewhere.getMap('faces').set(hex(mallory), faces.signFace('cd'.repeat(16), mallory, { face: picture(3), at: Date.now() }));
  assert.throws(() => faces.validateFaces(doc, elsewhere, { vaultId: VAULT, admitted: members(alice, mallory) }), /Invalid/);
});

test('a member changes or removes their picture as often as they like; an older one never comes back', () => {
  const doc = new Y.Doc(), alice = device();
  faces.writeFace(doc, VAULT, alice, picture(1));
  const first = copy(doc), firstEntry = doc.getMap('faces').get(hex(alice));
  assert.equal(faces.writeFace(doc, VAULT, alice, picture(1)), false, 'the same picture is not written again');
  assert.equal(faces.writeFace(doc, VAULT, alice, picture(2)), true);
  faces.validateFaces(first, doc, { vaultId: VAULT, admitted: members(alice) });
  assert.equal(faces.readFaces(doc, VAULT).get(hex(alice)), picture(2));
  const second = copy(doc);
  faces.writeFace(doc, VAULT, alice, '');
  faces.validateFaces(second, doc, { vaultId: VAULT, admitted: members(alice) });
  assert.equal(faces.readFaces(doc, VAULT).has(hex(alice)), false, 'removed: shown as the initial again');

  // The first picture, relayed again by someone after Alice changed it: refused.
  const replayed = copy(doc);
  replayed.getMap('faces').set(hex(alice), firstEntry);
  assert.throws(() => faces.validateFaces(doc, replayed, { vaultId: VAULT, admitted: members(alice) }), /older/);
  // Entries are replaced, never taken out.
  const removed = copy(doc);
  removed.getMap('faces').delete(hex(alice));
  assert.throws(() => faces.validateFaces(doc, removed, { vaultId: VAULT, admitted: members(alice) }), /cannot be removed/);
});

test('only members set pictures, nothing changes in lockdown, and nothing is dated ahead', () => {
  const doc = new Y.Doc(), alice = device(), stranger = device();
  const before = copy(doc);
  faces.writeFace(doc, VAULT, stranger, picture());
  assert.throws(() => faces.validateFaces(before, doc, { vaultId: VAULT, admitted: members(alice) }), /Only members/);
  faces.validateFaces(before, doc, { vaultId: VAULT, admitted: members(alice), historical: true }); // history keeps removed members' pictures
  const mine = copy(before);
  faces.writeFace(mine, VAULT, alice, picture());
  assert.throws(() => faces.validateFaces(before, mine, { vaultId: VAULT, locked: true, admitted: members(alice) }), /locked/);
  const ahead = copy(before);
  ahead.getMap('faces').set(hex(alice), faces.signFace(VAULT, alice, { face: picture(), at: Date.now() + 3 * 86400000 }));
  assert.throws(() => faces.validateFaces(before, ahead, { vaultId: VAULT, admitted: members(alice) }), /future/);
});

test('your picture is kept with your name, and anything else in its place is dropped', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-faces-registry-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const registry = createRegistry(path.join(dir, 'vaults.json'));
  await registry.setFace(picture());
  assert.equal((await registry.read()).face, picture());
  await registry.setFace('PHN2Zz4=');
  assert.equal((await registry.read()).face, '');
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(50);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a picture reaches the other member, waits out a lockdown, and survives the permission change', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-faces-sync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const start = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start();
    running.push(service);
    return service;
  };
  const alice = await start('alice'), bob = await start('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const aliceRoot = path.join(base, 'Committee');
  await fs.mkdir(aliceRoot);
  const { id: vaultId, invite } = await alice.createShared({ root: aliceRoot, name: 'Committee', alias: 'Alice' });
  await bob.join({ invite, root: path.join(base, 'Bob committee'), alias: 'Bob' });
  const ready = (s) => s.live(vaultId)?.permissions.ready && !s.live(vaultId).permissions.busy;
  await until(() => ready(alice) && ready(bob) && alice.live(vaultId).online().length > 0);
  const faceOf = (s, alias) => s.live(vaultId).members().find((m) => m.alias === alias)?.face;

  await alice.setFace(picture(1));
  await until(() => faceOf(bob, 'Alice') === picture(1));

  // Bob picks a picture while the vault is locked: it waits on his computer, and goes out when the lock lifts.
  await alice.setLocked(vaultId, true);
  await until(() => bob.live(vaultId).permissions.locked && ready(bob), 60000);
  await bob.setFace(picture(2));
  await delay(500);
  assert.equal(faceOf(alice, 'Bob'), '');
  assert.equal(faceOf(bob, 'Alice'), picture(1), 'the lock’s checkpoint kept Alice’s picture');
  await alice.setLocked(vaultId, false);
  await until(() => faceOf(alice, 'Bob') === picture(2));

  // Alice takes hers away: Bob sees her initial again.
  await alice.setFace('');
  await until(() => faceOf(bob, 'Alice') === '');
});
