'use strict';
/*
 * Index path records of a folder area (collab/docs.js rawOf/stored, areaTransport.pathSealFor): sealed under the area's
 * key, so a computer without it learns neither the name nor the folder, and keeps (and relays) the record untouched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');
const seal = require('../src/main/collab/areaSeal');
const { VaultDocs } = require('../src/main/collab/docs');
const { pathSealFor } = require('../src/main/collab/areaTransport');

const hex = (d) => d.publicKey.toString('hex');
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair();
const T = { bob: 'b0'.repeat(32), carol: 'c0'.repeat(32) };
const members = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: T.bob }, { device: hex(carol), creator: false, ticket: T.carol }];
const isAdmin = (d) => d === hex(alice);

const seed = new Y.Doc();
const made = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`person:${T.bob}`], write: [`person:${T.bob}`] }, { ctx: areas.contextOf({ areas: [] }, seed, members, isAdmin), members });
const policy = { areas: made.areas, isAdmin };
areas.giveKey(seed, made.area, made.key, { device: alice, members, ctx: areas.contextOf(policy, seed, members, isAdmin) });

/** A computer's documents over a copy of the shared index. */
function computer(device, from = seed) {
  const docs = new VaultDocs({ store: null, vaultId: 'v' });
  Y.applyUpdate(docs.index, Y.encodeStateAsUpdate(from));
  const shared = { device, permissions: policy, docs };
  docs.pathSeal = pathSealFor(shared);
  return docs;
}
const sync = (a, b) => Y.applyUpdate(b.index, Y.encodeStateAsUpdate(a.index));

test('a path record in an area is sealed in the index; one outside is not', () => {
  const bobs = computer(bob);
  const secret = bobs.add('Board/Minutes.md', 'text'), open = bobs.add('Open/Plan.md', 'text');
  const raw = bobs.files.get(secret);
  assert.ok(seal.isSealedRecord(raw));
  assert.ok(!JSON.stringify(raw).includes('Minutes') && !JSON.stringify(raw).includes('Board'));
  assert.equal(bobs.files.get(open).path, 'Open/Plan.md');
  assert.equal(bobs.entry(secret).path, 'Board/Minutes.md');
});

test('a reader sees the file; a non-reader sees nothing of it, and cannot rename or delete it', () => {
  const bobs = computer(bob), carols = computer(carol), alices = computer(alice);
  const id = bobs.add('Board/Minutes.md', 'text'), open = bobs.add('Open/Plan.md', 'text');
  sync(bobs, carols); sync(bobs, alices);
  assert.equal(alices.entry(id).path, 'Board/Minutes.md');
  assert.equal(carols.entry(id), null);
  assert.deepEqual(carols.live().map(([f]) => f), [open]);
  assert.deepEqual([...carols.layout().keys()], [open]);
  const before = JSON.stringify(carols.files.get(id));
  carols.remove(id); carols.update(id, { path: 'Elsewhere.md' });
  assert.equal(JSON.stringify(carols.files.get(id)), before, 'the sealed record is left as it was');
  assert.throws(() => carols.add('Board/New.md', 'text'), /do not hold the key/);
});

test('a reader renames and deletes inside the seal; moving out of the area writes it plain', () => {
  const bobs = computer(bob), id = bobs.add('Board/A.md', 'text');
  bobs.update(id, { path: 'Board/B.md' });
  assert.ok(seal.isSealedRecord(bobs.files.get(id)));
  assert.equal(bobs.entry(id).path, 'Board/B.md');
  bobs.update(id, { path: 'Public/B.md' });
  assert.equal(bobs.files.get(id).path, 'Public/B.md');
  bobs.update(id, { path: 'Board/C.md' });
  bobs.remove(id);
  assert.equal(bobs.entry(id).deleted, true);
  assert.ok(seal.isSealedRecord(bobs.files.get(id)));
});

test('records written before the area existed are sealed once a writer can; others are left alone', () => {
  const bobs = computer(bob), plain = bobs.add('Board/Old.md', 'text');
  bobs.pathSeal = { areaOf: () => null, keyFor: () => null };
  const id = bobs.add('Board/Older.md', 'text');
  assert.equal(bobs.files.get(id).path, 'Board/Older.md');
  bobs.pathSeal = pathSealFor({ device: bob, permissions: policy, docs: bobs });
  assert.equal(bobs.sealPaths('local', () => false), 0);
  assert.equal(bobs.sealPaths(), 1);
  assert.ok(seal.isSealedRecord(bobs.files.get(id)));
  assert.equal(bobs.entry(id).path, 'Board/Older.md');
  const carols = computer(carol); sync(bobs, carols);
  assert.equal(carols.sealPaths(), 0, 'no key, nothing to seal');
  assert.ok(plain);
});

test('a checkpoint keeps an area file sealed, and carries a record its maker cannot open', () => {
  const bobs = computer(bob), id = bobs.add('Board/Minutes.md', 'text');
  const carols = computer(carol); sync(bobs, carols);
  const { captureCheckpoint } = require('../src/main/collab/checkpoints');
  const cut = [];
  const put = async (bytes) => { cut.push(bytes); return { hash: 'h', size: bytes.length }; };
  return captureCheckpoint(carols, { put }, () => {}, null).catch(() => null).then(() => {
    const index = new Y.Doc(); Y.applyUpdate(index, cut[0]);
    assert.ok(seal.isSealedRecord(index.getMap('files').get(id)), 'not dropped, not opened');
    assert.ok(!JSON.stringify(index.getMap('files').get(id)).includes('Minutes'));
  });
});

test('only writers of an area change its files in the index; every member checks the signer', () => {
  const { validate, why } = require('../src/main/collab/areaIndexWrites');
  const roster = { list: () => members, entry: (d) => members.find((m) => m.device === d) || null };
  const shared = (device) => ({ device, permissions: policy, roster, docs: null });
  // Bob writes (named in write), Carol does not read, Alice is the creator.
  const bobs = computer(bob), base = new Y.Doc(); Y.applyUpdate(base, Y.encodeStateAsUpdate(bobs.index));
  const id = bobs.add('Board/Minutes.md', 'text'), open = bobs.add('Open/Plan.md', 'text');
  validate(shared(alice), base, bobs.index, hex(bob));
  validate(shared(alice), base, bobs.index, hex(alice));
  assert.throws(() => validate(shared(alice), base, bobs.index, hex(carol)), /Only people who can write in Board/);
  const carols = computer(carol); sync(bobs, carols);
  const after = new Y.Doc(); Y.applyUpdate(after, Y.encodeStateAsUpdate(carols.index));
  after.getMap('files').set(id, { path: 'Board/Sneaky.md', pathVersion: 2, kind: 'text' }); // plain, in the area
  assert.throws(() => validate(shared(alice), carols.index, after, hex(carol)), /Only people who can write in Board/);
  const outside = new Y.Doc(); Y.applyUpdate(outside, Y.encodeStateAsUpdate(carols.index));
  outside.getMap('files').set(open, { path: 'Open/Renamed.md', pathVersion: 2, kind: 'text' });
  validate(shared(alice), carols.index, outside, hex(carol)); // outside every area: anyone admitted
  // Before it changes anything, a computer asks for itself.
  assert.equal(why({ ...shared(bob), docs: bobs }, 'Board/New.md', { create: true }), '');
  assert.match(why({ ...shared(carol), docs: carols }, 'Board/New.md', { create: true }), /only read Board/);
  assert.match(why({ ...shared(carol), docs: carols }, 'Open/x.md', { move: true, sourcePath: 'Board/Minutes.md' }), /only read Board/);
  assert.equal(why({ ...shared(carol), docs: carols }, 'Open/x.md', { create: true }), '');
  assert.equal(why({ ...shared(carol), docs: carols }, 'Board/Minutes.md', {}), '', 'plain content edits are checked per note');
});

test('a checkpoint seals an area note body: a non-reader cannot read it, a reader can, a body under another note opens to nobody', async () => {
  const { captureCheckpoint } = require('../src/main/collab/checkpoints');
  const { openNote } = require('../src/main/collab/checkpointSeal');
  const bobs = computer(bob), id = bobs.add('Board/Minutes.md', 'text'), open = bobs.add('Open/Plan.md', 'text');
  const carols = computer(carol); sync(bobs, carols);
  const store = new Map();
  const put = async (bytes) => { const hash = String(store.size).padStart(64, '0'); store.set(hash, Buffer.from(bytes)); return { hash, size: bytes.length }; };
  const body = (text) => { const d = new Y.Doc(); d.getText('body').insert(0, text); return d; };
  bobs.text = async (f) => body(f === id ? 'secret words' : 'plain words');
  const shared = { device: bob, permissions: policy, docs: bobs, roster: { known: new Map() } };
  const cut = await captureCheckpoint(bobs, { put }, () => {}, shared);
  const sealed = store.get(cut.docs[id].hash), plain = store.get(cut.docs[open].hash);
  assert.ok(seal.peek(sealed) && !sealed.includes('secret'), 'the area body is ciphertext');
  assert.equal(seal.peek(plain), null, 'a body outside every area stays plain');
  const read = (docs, dev, bytes, f = id) => { const out = openNote({ device: dev, permissions: policy }, docs, f, bytes); if (!out) return null; const d = new Y.Doc(); Y.applyUpdate(d, out); return d.getText('body').toString(); };
  assert.equal(read(bobs, bob, sealed), 'secret words');
  assert.equal(read(carols, carol, sealed), null, 'a non-reader keeps the bytes and applies nothing');
  assert.equal(read(carols, carol, plain, open), 'plain words');
  assert.equal(read(bobs, bob, sealed, open), null, 'sealed bytes under a note outside the area open to nobody');
});

test('a media file in an area goes only to a member who may read it', async () => {
  const { sendBlob } = require('../src/main/collab/peerBlobs');
  const bobs = computer(bob);
  const id = bobs.add('Board/Chart.png', 'blob', { hash: 'ab'.repeat(32), size: 3 });
  const shared = { device: bob, permissions: policy, docs: bobs, roster: { list: () => members, entry: (d) => members.find((m) => m.device === d) },
    bridge: { readBlob: async () => Buffer.from('png') }, runtime: { transport: { sealBlob: (file, entry, plain) => plain } } }; // sealing itself: collabEveryoneScope.test.js
  const ask = async (who) => {
    const frames = [], deferred = new Map();
    const peer = { sending: new Set(), blobWakeups: new Map(), deferredBlobs: deferred, closed: false, device: hex(who), shared, policy: { ready: true },
      close() {}, conn: { once() {}, off() {} } };
    sendBlob(peer, (...f) => { frames.push(f); }, { file: id, hash: 'ab'.repeat(32) });
    await new Promise((r) => setTimeout(r, 20));
    return frames;
  };
  assert.equal((await ask(bob)).length, 1, 'a reader gets it');
  assert.equal((await ask(carol)).length, 0, 'a non-reader who knows the id and hash gets nothing');
});
