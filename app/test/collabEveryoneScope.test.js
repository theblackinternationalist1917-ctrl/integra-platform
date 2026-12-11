'use strict';
/*
 * The Everyone scope (collab/everyoneScope.js, areas.js): a policy field naming the vault-wide key's epochs, the key
 * sealed per member in the index, a new epoch when a member is removed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');

const hex = (d) => d.publicKey.toString('hex');
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair();
const members = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: 'b0'.repeat(32) }, { device: hex(carol), creator: false, ticket: 'c0'.repeat(32) }];
const isAdmin = (d) => d === hex(alice);

test('the scope is a checked policy field, and an area-shaped record that every member reads', () => {
  const { everyone, key } = areas.nextEveryone({});
  assert.equal(everyone.epoch, 0);
  assert.equal(areas.readEveryone(everyone), everyone);
  for (const bad of [null, {}, { epoch: 0, checks: [] }, { epoch: 1, checks: [everyone.checks[0]] }, { epoch: 0, checks: ['zz'] }, { epoch: 0, checks: everyone.checks, extra: 1 }, { epoch: 99, checks: [] }]) {
    assert.throws(() => areas.readEveryone(bad), /Invalid vault scope/);
  }
  const next = areas.nextEveryone({ everyone });
  assert.equal(next.everyone.epoch, 1);
  assert.deepEqual(next.everyone.checks.slice(0, 1), everyone.checks);
  assert.notDeepEqual(next.key, key);
  const area = areas.everyoneArea({ everyone });
  const index = new Y.Doc(), ctx = areas.contextOf({ everyone }, index, members, isAdmin);
  assert.deepEqual(areas.readerDevices(area, ctx, members).sort(), members.map((m) => m.device).sort());
  assert.equal(areas.everyoneArea({}), null);
});

test('the key reaches every member sealed to their device only; a later member gets it healed; a removed one is not given the next', () => {
  const index = new Y.Doc();
  const first = areas.nextEveryone({});
  const policy = { everyone: first.everyone, areas: [] };
  const two = members.slice(0, 2);
  areas.giveKey(index, areas.everyoneArea(policy), first.key, { device: alice, members: two, ctx: areas.contextOf(policy, index, two, isAdmin) });
  const area = areas.everyoneArea(policy);
  assert.deepEqual(areas.openKey(index, area, 0, alice), first.key);
  assert.deepEqual(areas.openKey(index, area, 0, bob), first.key);
  assert.equal(areas.openKey(index, area, 0, carol), null);
  // Carol joins: any holder hands the key on.
  assert.equal(areas.heal(index, { device: bob, members, ctx: areas.contextOf(policy, index, members, isAdmin) }), 1);
  assert.deepEqual(areas.openKey(index, area, 0, carol), first.key);
  // Carol is removed: the next epoch is sealed to the two who remain.
  const second = areas.nextEveryone(policy), after = { ...policy, everyone: second.everyone };
  areas.giveKey(index, areas.everyoneArea(after), second.key, { device: alice, members: two, ctx: areas.contextOf(after, index, two, isAdmin) });
  const next = areas.everyoneArea(after);
  assert.deepEqual(areas.openKey(index, next, 1, bob), second.key);
  assert.equal(areas.openKey(index, next, 1, carol), null, 'nothing new for the removed member');
  assert.deepEqual(areas.openKey(index, next, 0, carol), first.key, 'what she already held she keeps');
});

test('the index accepts the scope’s keys from members and never lets one be taken away', () => {
  const before = new Y.Doc(), policy = { everyone: areas.nextEveryone({}).everyone, areas: [] };
  const first = areas.nextEveryone({});
  const staged = new Y.Doc(); Y.applyUpdate(staged, Y.encodeStateAsUpdate(before));
  areas.giveKey(staged, areas.everyoneArea({ everyone: first.everyone }), first.key, { device: bob, members, ctx: areas.contextOf({ everyone: first.everyone }, staged, members, isAdmin) });
  const run = (b, s, author, extra = {}) => areas.validateAreaKeys(b, s, { author, areas: [], members, isAdmin, ctx: areas.contextOf(policy, s, members, isAdmin), ...extra });
  // The very first epoch comes from an administrator, before the policy that names it is signed.
  assert.throws(() => run(before, staged, hex(bob), { ctx: areas.contextOf({}, staged, members, isAdmin) }), /may not be given/);
  const adminStaged = new Y.Doc();
  areas.giveKey(adminStaged, areas.everyoneArea({ everyone: first.everyone }), first.key, { device: alice, members, ctx: areas.contextOf({ everyone: first.everyone }, adminStaged, members, isAdmin) });
  run(before, adminStaged, hex(alice), { ctx: areas.contextOf({}, adminStaged, members, isAdmin) });
  // Once named, a member's box for another member is fine; removing boxes is not.
  const named = { everyone: first.everyone, areas: [] };
  run(adminStaged, adminStaged, hex(bob), { ctx: areas.contextOf(named, adminStaged, members, isAdmin) });
  assert.throws(() => areas.validateAreaKeys(adminStaged, new Y.Doc(), { author: hex(alice), areas: [], members, isAdmin, ctx: areas.contextOf(named, new Y.Doc(), members, isAdmin) }), /cannot be taken away/);
});

// --- live: three computers on a local testnet -------------------------------------------------------------------
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const scope = require('../src/main/collab/everyoneScope');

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

test('live: the creator makes the scope, every member gets its key, and removing a member starts a new epoch without her', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-every-')));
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
  await step(1, () => [a, b, c].every((m) => m.live(id).roster.list().length === 3));
  assert.equal(a.live(id).permissions.everyone, null, 'a vault starts without it, as before');
  assert.equal(await scope.ensure(a.live(id)), true);
  assert.equal(await scope.ensure(a.live(id)), false);
  await step(2, () => [b, c].every((m) => m.live(id).permissions.everyone?.epoch === 0));
  const heal = require('../src/main/collabAccessIpc').healAreas;
  const holds = (svc, epoch) => areas.openKey(svc.live(id).docs.index, areas.everyoneArea(svc.live(id).permissions), epoch, svc.live(id).device);
  await step(3, () => { for (const m of [a, b, c]) heal(m.live(id)); return [a, b, c].every((m) => holds(m, 0)); });
  assert.deepEqual(holds(b, 0), holds(c, 0));
  const perms = a.live(id).permissions;
  const dropped = perms.make({ locked: perms.locked, readOnly: [...perms.readOnly], areas: perms.areas, everyone: null, cut: perms.cut });
  await assert.rejects(perms.accept(dropped), /Sealed sharing cannot be switched off/, 'a later policy cannot drop the scope');
  assert.equal(a.live(id).permissions.everyone?.epoch, 0);
  assert.equal(await b.live(id).permissions.isAdmin(), false);
  await assert.rejects(scope.advance(b.live(id)), /Only administrators/);

  await a.remove(id, c.live(id).device.publicKey.toString('hex'));
  await step(4, () => a.live(id)?.permissions.everyone?.epoch === 1 && b.live(id)?.permissions.everyone?.epoch === 1);
  await step(5, () => { for (const m of [a, b]) heal(m.live(id)); return holds(a, 1) && holds(b, 1); });
  assert.deepEqual(holds(a, 1), holds(b, 1));
  assert.notDeepEqual(holds(a, 1), holds(a, 0));
  assert.equal(c.live(id) ? holds(c, 1) : null, null, 'the removed member never holds the new key');
});

test('live: once the vault has the scope, a note outside every folder travels and rests sealed; a member without the key relays ciphertext and learns no name', async (t) => {
  const seal = require('../src/main/collab/areaSeal');
  const { healAreas } = require('../src/main/collabAccessIpc');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-every2-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => { const s = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }); running.push(s); return s.start(); };
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  const a = await mac('alice'), b = await mac('bob'), c = await mac('carol');
  const home = path.join(root, 'Field'); await fs.mkdir(home);
  const { id } = await a.createShared({ root: home, name: 'Field', alias: 'Alice' });
  const enter = async (svc, name) => { const dir = path.join(root, name); await fs.mkdir(dir); await svc.join({ invite: await a.invite(id), root: dir, alias: name }); };
  await enter(b, 'Bob');
  await step(1, () => [a, b].every((m) => m.live(id).roster.list().length === 2));
  await scope.ensure(a.live(id));
  await step(2, () => b.live(id).permissions.everyone?.epoch === 0 && a.live(id).permissions.hash === b.live(id).permissions.hash && b.live(id).permissions.ready);
  await step(3, () => { healAreas(a.live(id)); healAreas(b.live(id)); return areas.openKey(b.live(id).docs.index, areas.everyoneArea(b.live(id).permissions), 0, b.live(id).device); });
  const shared = a.live(id);
  const fileId = shared.docs.add('Plan.md', 'text');
  (await shared.docs.text(fileId)).getText('body').insert(0, 'the quiet plan');
  await step(4, async () => (await b.live(id).docs.text(fileId)).getText('body').toString() === 'the quiet plan');
  assert.equal(b.live(id).docs.entry(fileId).path, 'Plan.md');
  assert.ok(seal.isSealedRecord(shared.docs.files.get(fileId)), 'the path record is sealed in the index');
  for (const m of [a, b]) for (const { payload } of m.live(id).runtime.evidence.records(fileId)) { assert.ok(seal.peek(payload)); assert.ok(!payload.includes('quiet')); }
  for (const m of [a, b]) for (const { header } of m.live(id).runtime.evidence.records(fileId)) assert.ok(header.v === 2 && header.seq >= 1, 'signed with its place in the author’s run');
  // Carol arrives afterwards and, holding no key yet, relays only ciphertext.
  await enter(c, 'Carol');
  await step(5, () => c.live(id).roster.list().length === 3 && c.live(id).permissions.ready && c.live(id).docs.files.has(fileId));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const leaked = require('node:child_process').execSync(`grep -rl quiet "${root}/carol-userdata" "${root}/Carol" 2>/dev/null || true`).toString();
  assert.equal(leaked, '', 'the words are nowhere on the keyless member’s disk');
  assert.equal(c.live(id).docs.entry(fileId), null, 'no name without the key');
  assert.equal((await c.live(id).docs.text(fileId)).getText('body').toString(), '');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await assert.rejects(fs.stat(path.join(root, 'Carol', 'Plan.md')));
  // A holder hands her the key and she reads it.
  await step(6, () => { healAreas(b.live(id)); return areas.openKey(c.live(id).docs.index, areas.everyoneArea(c.live(id).permissions), 0, c.live(id).device); });
  await step(7, async () => c.live(id).docs.entry(fileId)?.path === 'Plan.md');
  await step(8, async () => (await c.live(id).docs.text(fileId)).getText('body').toString() === 'the quiet plan');
});

test('live: a media file in a vault with the scope crosses the wire sealed and is saved whole by a member', async (t) => {
  const seal = require('../src/main/collab/areaSeal');
  const { healAreas } = require('../src/main/collabAccessIpc');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-every3-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => { const s = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }); running.push(s); return s.start(); };
  const opened = [];
  const real = seal.openBytes;
  seal.openBytes = (keyFor, context, bytes, max) => { const out = real(keyFor, context, bytes, max); if (String(context).startsWith('blob:')) opened.push({ context, sealed: bytes, plain: out }); return out; };
  t.after(async () => { seal.openBytes = real; for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  const a = await mac('alice'), b = await mac('bob');
  const home = path.join(root, 'Field'); await fs.mkdir(home);
  const { id } = await a.createShared({ root: home, name: 'Field', alias: 'Alice' });
  const dir = path.join(root, 'Bob'); await fs.mkdir(dir);
  await b.join({ invite: await a.invite(id), root: dir, alias: 'Bob' });
  await step(1, () => [a, b].every((m) => m.live(id).roster.list().length === 2));
  await scope.ensure(a.live(id));
  await step(2, () => { healAreas(a.live(id)); healAreas(b.live(id)); return areas.openKey(b.live(id).docs.index, areas.everyoneArea(b.live(id).permissions), 0, b.live(id).device); });
  const picture = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n'), Buffer.from('a secret picture '.repeat(5000))]);
  await fs.writeFile(path.join(home, 'pic.png'), picture);
  await step(3, async () => (await fs.readFile(path.join(dir, 'pic.png'))).equals(picture));
  assert.ok(opened.length >= 1, 'the bytes were opened from a seal');
  assert.ok(opened[0].sealed.length > picture.length && !opened[0].sealed.includes('secret picture'), 'what arrived was ciphertext');
  assert.ok(opened[0].plain.equals(picture));
});

test('live: a sealed snapshot lets members drop the signed updates it stands in for, and the note still reads the same', async (t) => {
  const { healAreas } = require('../src/main/collabAccessIpc');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-every4-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => { const s = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }); running.push(s); return s.start(); };
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  const a = await mac('alice'), b = await mac('bob');
  const home = path.join(root, 'Field'); await fs.mkdir(home);
  const { id } = await a.createShared({ root: home, name: 'Field', alias: 'Alice' });
  const dir = path.join(root, 'Bob'); await fs.mkdir(dir);
  await b.join({ invite: await a.invite(id), root: dir, alias: 'Bob' });
  await step(1, () => [a, b].every((m) => m.live(id).roster.list().length === 2));
  await scope.ensure(a.live(id));
  await step(2, () => { healAreas(a.live(id)); healAreas(b.live(id)); return areas.openKey(b.live(id).docs.index, areas.everyoneArea(b.live(id).permissions), 0, b.live(id).device); });
  const shared = a.live(id);
  const fileId = shared.docs.add('Log.md', 'text');
  const text = (await shared.docs.text(fileId)).getText('body');
  for (let i = 0; i < 8; i += 1) { text.insert(text.length, `line ${i}\n`); await new Promise((r) => setTimeout(r, 120)); }
  const want = text.toString();
  await step(3, async () => (await b.live(id).docs.text(fileId)).getText('body').toString() === want);
  const held = (m) => m.live(id).runtime.evidence.records(fileId).length;
  await step(4, () => held(a) > 3 && held(b) > 3);
  assert.deepEqual(await a.live(id).snapshots.publish(1000), [], 'a quiet document is left alone');
  const sent = await a.live(id).snapshots.publish(3);
  assert.ok(sent.includes(fileId));
  await step(5, () => held(a) === 1 && held(b) === 1);
  assert.equal((await b.live(id).docs.text(fileId)).getText('body').toString(), want);
});

test('a file dropped for want of a key is asked for again once the key is here, and not before', () => {
  const { rewantBlobs } = require('../src/main/collabAccessIpc');
  let holds = false;
  const asked = [];
  const shared = {
    blobWants: new Map([['f1', 'h1'], ['f2', 'old']]),
    docs: { entry: (id) => (id === 'f1' ? { hash: 'h1', path: 'a.png' } : { hash: 'new', path: 'b.png' }) },
    runtime: { transport: { holdsBlobKey: () => holds } },
    peers: new Set([{ authed: true, wantBlob: (f, h) => asked.push([f, h]) }, { authed: false, wantBlob: () => asked.push('unauthed') }]),
  };
  rewantBlobs(shared);
  assert.deepEqual(asked, []);
  holds = true;
  rewantBlobs(shared);
  assert.deepEqual(asked, [['f1', 'h1']], 'only the current version, only to a member who is in');
});
