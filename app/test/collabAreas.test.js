'use strict';
/*
 * Folder access (collab/areas.js): the model, the signed policy fields (a policy without them hashes
 * as it did), and area keys — held by readers only, a new epoch when readers are lost, and checked as they arrive.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');
const groups = require('../src/main/collab/groups');
const { admitByAdmin } = require('../src/main/collab/admission');
const { Permissions, makeRoles, policyId } = require('../src/main/collab/permissions');

const hex = (d) => d.publicKey.toString('hex');
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
const alice = keys.newSigningPair(), admin2 = keys.newSigningPair(), bob = keys.newSigningPair(), carol = keys.newSigningPair(), dan = keys.newSigningPair();
const T = { admin2: 'a2'.repeat(32), bob: 'b0'.repeat(32), carol: 'c0'.repeat(32), dan: 'd0'.repeat(32) };
const members = [
  { device: hex(alice), creator: true, ticket: null }, { device: hex(admin2), creator: false, ticket: T.admin2 },
  { device: hex(bob), creator: false, ticket: T.bob }, { device: hex(carol), creator: false, ticket: T.carol }, { device: hex(dan), creator: false, ticket: T.dan },
];
const isAdmin = (d) => d === hex(alice) || d === hex(admin2);
const GROUP = '11'.repeat(16);
const index = () => { const doc = new Y.Doc(); doc.getMap('groups').set(GROUP, { name: 'Board', people: [T.carol], epoch: 0, since: 1, checks: ['00'.repeat(16)] }); return doc; };
const ctxOf = (list, doc = index()) => areas.contextOf({ areas: list }, doc, members, isAdmin);

test('who may open a folder: the creator always, administrators unless strict, then readers, writers, groups', () => {
  const doc = index();
  const made = areas.saveArea([], { folder: 'Field reports', name: 'Field', read: [`group:${GROUP}`], write: [`person:${T.dan}`, `person:${T.bob}`], strict: false }, { ctx: ctxOf([], doc), members });
  const ctx = ctxOf(made.areas, doc), a = made.area;
  const at = (person) => areas.accessOf(a, person, ctx, areas.everyoneOf(members));
  assert.equal(at('creator'), 'write');
  assert.equal(at(T.admin2), 'write');
  assert.equal(at(T.bob), 'write');
  assert.equal(at(T.dan), 'write', 'named as a person');
  assert.equal(at(T.carol), 'read', 'through the group');
  assert.equal(areas.accessOf({ ...a, strict: true }, T.admin2, ctx), null, 'a strict area leaves unlisted administrators out');
  assert.equal(areas.accessOf({ ...a, strict: true }, 'creator', ctx), 'write', 'but never the creator');
  assert.deepEqual(areas.readerDevices(a, ctx, members).sort(), members.map((m) => m.device).sort());
  assert.equal(areas.areaFor(made.areas, 'Field reports/2026/a.md'), a);
  assert.equal(areas.areaFor(made.areas, 'Field reports 2/a.md'), null);
});

test('areas never nest, a name is needed, and what an area names cannot be deleted', () => {
  const ctx = ctxOf([]);
  const one = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`group:${GROUP}`], write: [] }, { ctx, members });
  assert.throws(() => areas.saveArea(one.areas, { folder: 'Board/Minutes', name: 'M', read: [], write: [] }, { ctx: ctxOf(one.areas), members }), /Already inside Board/);
  assert.throws(() => areas.saveArea(one.areas, { folder: 'Bo', name: '', read: [], write: [] }, { ctx: ctxOf(one.areas), members }), /Name the access/);
  assert.throws(() => areas.saveArea(one.areas, { id: '22'.repeat(16), folder: 'X', name: 'X', read: [], write: [] }, { ctx: ctxOf(one.areas), members }), /no longer exists/);
  assert.match(areas.groupInUse(GROUP, one.areas), /Board still controls access to Board/);
  assert.equal(areas.groupInUse('33'.repeat(16), one.areas), null);
});

test('area keys: readers hold them, others do not; losing readers starts a new epoch they do not get; nothing is deleted', () => {
  const doc = index();
  const first = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`person:${T.bob}`, `person:${T.carol}`], write: [] }, { ctx: ctxOf([], doc), members });
  assert.ok(first.key);
  const ctx1 = ctxOf(first.areas, doc);
  areas.giveKey(doc, first.area, first.key, { device: alice, members, ctx: ctx1 });
  const open = (a, device, epoch = a.epoch) => areas.openKey(doc, a, epoch, device);
  assert.ok(open(first.area, bob) && open(first.area, carol) && open(first.area, alice) && open(first.area, admin2));
  assert.equal(open(first.area, dan), null, 'a non-reader holds no key');
  assert.ok(!JSON.stringify([...doc.getMap('areaKeys').entries()]).includes(first.key.toString('base64')), 'the key is only ever sealed');
  // Carol is taken off: epoch 1 with a new key, which Carol is not given and Bob is.
  const second = areas.saveArea(first.areas, { id: first.area.id, folder: 'Board', name: 'Board', read: [`person:${T.bob}`], write: [] }, { ctx: ctx1, members });
  assert.equal(second.area.epoch, 1);
  assert.ok(second.key);
  const ctx2 = ctxOf(second.areas, doc);
  areas.giveKey(doc, second.area, second.key, { device: alice, members, ctx: ctx2 });
  assert.ok(open(second.area, bob) && !open(second.area, carol));
  assert.ok(open(second.area, carol, 0), 'what Carol could read before stays readable to her');
  // Adding someone back keeps the key: Bob (who holds it) hands it on.
  const third = areas.saveArea(second.areas, { id: first.area.id, folder: 'Board', name: 'Board', read: [`person:${T.bob}`, `person:${T.carol}`], write: [] }, { ctx: ctx2, members });
  assert.equal(third.key, null);
  assert.equal(third.area.epoch, 1);
  const before = doc.getMap('areaKeys').size;
  assert.equal(areas.heal(doc, { device: carol, members, ctx: ctxOf(third.areas, doc) }), 0, 'Carol has no key to hand on');
  assert.ok(areas.heal(doc, { device: bob, members, ctx: ctxOf(third.areas, doc) }) >= 1);
  assert.ok(doc.getMap('areaKeys').size > before);
  assert.ok(open(third.area, carol), 're-adding restores access');
});

test('a policy without areas hashes as before, and one with them verifies, binds them and is refused if they are bent', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-areas-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = keys.newSigningPair(), id = keys.vaultIdFor(root.publicKey), device = keys.newSigningPair();
  const credential = admitByAdmin(id, root.secretKey, device.publicKey);
  const roles = makeRoles(id, 0, hex(device), [], root.secretKey);
  const mk = (n) => new Permissions({ file: path.join(dir, `p${n}.json`), vaultId: id, adminPublicKey: root.publicKey, adminSecretKey: root.secretKey, device, credential });
  const p = mk(1); p.roles = roles;
  const cut = { index: { hash: 'b'.repeat(64), size: 1 }, docs: {} };
  const plain = p.make({ cut, readOnly: [], locked: false });
  assert.equal(Object.hasOwn(plain.heads[0], 'areas'), false);
  assert.equal(Object.hasOwn(plain.heads[0], 'memberInvites'), false);
  const made = areas.saveArea([], { folder: 'Board', name: 'Board', read: [], write: [] }, { ctx: ctxOf([]), members });
  const packet = p.make({ cut, readOnly: [], locked: false, areas: made.areas });
  assert.notEqual(policyId(packet.heads[0]), policyId(plain.heads[0]));
  const q = mk(2); await q.accept(packet);
  assert.deepEqual(q.areas, made.areas);
  const bent = JSON.parse(JSON.stringify(packet)); bent.heads[0].areas[0].read = [`person:${T.bob}`];
  await assert.rejects(() => mk(3).accept(bent), /signed by an administrator|Invalid shared-vault permissions/);
  const odd = JSON.parse(JSON.stringify(packet)); odd.heads[0].areas = [];
  await assert.rejects(() => mk(4).accept(odd), /Invalid shared-vault permissions/);
  assert.equal(mk(5).areas.length, 0);
});

test('area keys arriving in the index are checked: only a reader may be given one, only by a reader, never changed', () => {
  const doc = index();
  const made = areas.saveArea([], { folder: 'Board', name: 'Board', read: [`person:${T.bob}`], write: [] }, { ctx: ctxOf([], doc), members });
  const ctx = ctxOf(made.areas, doc);
  const check = (before, after, author, extra = {}) => areas.validateAreaKeys(before, after, { author: hex(author), areas: made.areas, members, isAdmin, ctx, ...extra });
  const empty = copy(doc);
  // Before the policy names the area, an administrator may seal the key; a plain member may not.
  const early = copy(doc); areas.giveKey(early, made.area, made.key, { device: alice, members, ctx });
  check(empty, early, alice, { areas: [] });
  assert.throws(() => check(empty, early, bob, { areas: [] }), /handed on only by its giver|may not be given/);
  // Once it does, boxes go only between readers.
  const forDan = copy(doc); forDan.getMap('areaKeys').set(`${made.area.id}:0:${hex(dan)}:${hex(alice)}`, { box: 'AAAA' });
  assert.throws(() => check(empty, forDan, alice), /may not be given/);
  const given = copy(early);
  assert.throws(() => check(early, (() => { const d = copy(early); const k = [...d.getMap('areaKeys').keys()][0]; d.getMap('areaKeys').set(k, { box: 'BBBB' }); return d; })(), alice), /cannot be changed/);
  assert.throws(() => check(early, (() => { const d = copy(early); d.getMap('areaKeys').delete([...d.getMap('areaKeys').keys()][0]); return d; })(), alice), /cannot be taken away/);
  assert.throws(() => check(empty, early, alice, { locked: true }), /locked/);
  check(early, given, alice);
});
