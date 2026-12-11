'use strict';
/*
 * Area notes on the wire (collab/areaTransport.js): sealed at the signing boundary, opened only by readers, relayed
 * unopened by everyone else, and writes checked per area.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');
const seal = require('../src/main/collab/areaSeal');
const { transportFor } = require('../src/main/collab/areaTransport');

const hex = (d) => d.publicKey.toString('hex');
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair();
const T = { bob: 'b0'.repeat(32), carol: 'c0'.repeat(32) };
const members = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: T.bob }, { device: hex(carol), creator: false, ticket: T.carol }];
const isAdmin = (d) => d === hex(alice);
const FILE = 'f1'.repeat(16), OTHER = 'f2'.repeat(16);

// One shared index (the keys inside it are sealed per device), and a stub vault per device that reads it.
const index = new Y.Doc();
const made = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`person:${T.bob}`], write: [`person:${T.bob}`] }, { ctx: areas.contextOf({ areas: [] }, index, members, isAdmin), members });
const policy = { areas: made.areas, isAdmin };
areas.giveKey(index, made.area, made.key, { device: alice, members, ctx: areas.contextOf(policy, index, members, isAdmin) });
const entries = { [FILE]: { path: 'Board/Minutes.md', kind: 'text' }, [OTHER]: { path: 'Open/Plan.md', kind: 'text' } };
const vault = (device) => ({
  device, permissions: policy, docs: { index, entry: (id) => entries[id] || null },
  roster: { list: () => members, entry: (d) => members.find((m) => m.device === d) || null },
});
const update = (text) => { const doc = new Y.Doc(); doc.getText('body').insert(0, text); return Buffer.from(Y.encodeStateAsUpdate(doc)); };

test('a note in an area is sealed for the wire, a note outside is not', () => {
  const t = transportFor(vault(bob)), secret = update('the board met in secret');
  const wire = t.seal(FILE, secret);
  assert.deepEqual(seal.peek(wire), { area: made.area.id, epoch: 0 });
  assert.ok(!wire.includes('secret'));
  assert.deepEqual(t.seal(OTHER, secret), secret);
  assert.deepEqual(t.seal('index', secret), secret);
});

test('readers open it; a non-reader gets nothing to apply but can hold the ciphertext', () => {
  const wire = transportFor(vault(bob)).seal(FILE, update('minutes'));
  assert.deepEqual(transportFor(vault(alice)).open(FILE, wire).plain, transportFor(vault(bob)).open(FILE, wire).plain);
  assert.deepEqual(transportFor(vault(carol)).open(FILE, wire), { opaque: true });
  assert.throws(() => transportFor(vault(carol)).seal(FILE, update('x')), /do not hold the key/);
  const text = new Y.Doc(); Y.applyUpdate(text, transportFor(vault(alice)).open(FILE, wire).plain);
  assert.equal(text.getText('body').toString(), 'minutes');
});

test('a seal belongs to its note: another note’s, a note outside the area, and damaged bytes are refused; old plain history is accepted', () => {
  const t = transportFor(vault(bob)), wire = t.seal(FILE, update('minutes'));
  entries[OTHER] = { path: 'Board/Second.md', kind: 'text' };
  assert.throws(() => t.open(OTHER, wire), /damaged/, 'sealed for note one, replayed as note two');
  entries[OTHER] = { path: 'Open/Plan.md', kind: 'text' };
  assert.deepEqual(t.open(OTHER, wire), { opaque: true }, 'a note outside every area has no key for it');
  const bent = Buffer.from(wire); bent[bent.length - 1] ^= 1;
  assert.throws(() => t.open(FILE, bent), /damaged/);
  const old = update('written before the area existed');
  assert.deepEqual(t.open(FILE, old).plain, old);
});

test('only a writer of the area may write its notes', () => {
  assert.equal(transportFor(vault(bob)).mayWrite(FILE, hex(bob)), true);
  assert.equal(transportFor(vault(bob)).mayWrite(FILE, hex(alice)), true, 'the creator always writes');
  assert.equal(transportFor(vault(bob)).mayWrite(FILE, hex(carol)), false);
  assert.equal(transportFor(vault(bob)).mayWrite(FILE, 'ff'.repeat(32)), false, 'unknown device');
  assert.equal(transportFor(vault(bob)).mayWrite(OTHER, hex(carol)), true, 'outside every area');
});

// --- live: three computers on a local testnet -------------------------------------------------------------------
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const groups = require('../src/main/collab/groups');
const { saveArea } = require('../src/main/collabAccessIpc');

const protection = { encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'), decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, '') };
async function until(check, ms = 40000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const step = (n, f) => until(f).catch((e) => { throw new Error(`step ${n}: ${e.message}`); });
test('live: a note in a folder area reaches its reader in words and its non-reader only as ciphertext', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-area-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => { const s = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }); running.push(s); return s.start(); };
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  const a = await mac('alice'), b = await mac('bob'), c = await mac('carol');
  const home = path.join(root, 'Field'); await fs.mkdir(home);
  const { id } = await a.createShared({ root: home, name: 'Field', alias: 'Alice' });
  for (const [svc, name] of [[b, 'Bob'], [c, 'Carol']]) {
    const dir = path.join(root, name); await fs.mkdir(dir);
    await svc.join({ invite: await a.invite(id), root: dir, alias: name });
  }
  await step(1, () => a.live(id).roster.list().length === 3 && b.live(id).roster.list().length === 3 && c.live(id).roster.list().length === 3);
  const shared = a.live(id);
  const person = (svc) => groups.personOf(shared.roster.entry(svc.live(id).device.publicKey.toString('hex')));
  const state = await saveArea(shared, { folder: 'Board', name: 'Board', read: [`person:${person(b)}`], write: [], strict: false });
  const area = state.areas[0];
  await step(2, () => b.live(id).permissions.areas.length === 1 && c.live(id).permissions.areas.length === 1);
  await step(3, () => areas.openKey(b.live(id).docs.index, b.live(id).permissions.areas[0], 0, b.live(id).device));
  assert.equal(areas.openKey(c.live(id).docs.index, c.live(id).permissions.areas[0], 0, c.live(id).device), null, 'Carol holds no key');

  await step(9, () => [a, b, c].every((m) => m.live(id).permissions.ready && !m.live(id).permissions.busy && m.live(id).permissions.hash === shared.permissions.hash));
  const fileId = shared.docs.add('Board/Minutes.md', 'text');
  const note = await shared.docs.text(fileId);
  note.getText('body').insert(0, 'the board met in secret');
  await step(4, async () => (await b.live(id).docs.text(fileId)).getText('body').toString() === 'the board met in secret');
  // Carol's computer holds the signed ciphertext, applies nothing, and never had the words.
  await step(5, () => c.live(id).runtime.evidence.records(fileId).length > 0);
  for (const { payload } of c.live(id).runtime.evidence.records(fileId)) {
    assert.ok(seal.peek(payload), 'sealed');
    assert.ok(!payload.includes('secret'));
  }
  assert.equal((await c.live(id).docs.text(fileId)).getText('body').toString(), '');
  // The index names the file only to those who can open its record; Carol's computer makes no file of it.
  assert.ok(seal.isSealedRecord(c.live(id).docs.files.get(fileId)));
  assert.equal(c.live(id).docs.entry(fileId), null);
  assert.equal(b.live(id).docs.entry(fileId).path, 'Board/Minutes.md');
  await step(6, async () => (await fs.readFile(path.join(root, 'Bob', 'Board', 'Minutes.md'), 'utf8').catch(() => '')).includes('secret'));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await assert.rejects(fs.stat(path.join(root, 'Carol', 'Board')), 'a non-reader gets no folder or file of that name');
  await assert.rejects(fs.stat(path.join(root, 'Carol', 'Board', 'Minutes.md')));
  // Bob’s computer keeps what it was sent sealed too, in the evidence it relays from.
  for (const { payload } of b.live(id).runtime.evidence.records(fileId)) assert.ok(!payload.includes('secret'));
});
