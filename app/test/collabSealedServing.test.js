'use strict';
/*
 * Sealed serving while locked (collab/sealedServing.js, serviceLock.js): a shared vault with the Everyone scope keeps
 * relaying for its members while the app is locked, holding no content key and loading no note, and reads again on unlock.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const scope = require('../src/main/collab/everyoneScope');
const areas = require('../src/main/collab/areas');
const serving = require('../src/main/collab/sealedServing');
const { healAreas } = require('../src/main/collabAccessIpc');

const protection = { encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'), decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, '') };
async function until(check, ms = 100000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const step = (n, f) => until(f).catch((e) => { throw new Error(`step ${n}: ${e.message}`); });

test('the gate: only a locked vault that has the scope serves sealed, and only for notes', () => {
  const note = 'ab'.repeat(16);
  assert.equal(serving.engaged({ contentLocked: true, permissions: { everyone: { epoch: 0 } } }), true);
  assert.equal(serving.engaged({ contentLocked: true, permissions: {} }), false, 'no scope: the wire is readable, so the vault serves as it did');
  assert.equal(serving.engaged({ contentLocked: false, permissions: { everyone: {} } }), false);
  const locked = { contentLocked: true, permissions: { everyone: {} } };
  assert.equal(serving.relayOnly(locked, note), true);
  assert.equal(serving.relayOnly(locked, 'index'), false, 'the index stays loaded so the policy can be followed');
  assert.equal(serving.relayOnly(locked, '../etc'), false);
  assert.equal(serving.stand.getText('body').toString(), '');
});

test('live: a locked computer holds no key and loads no note, still relays sealed updates, and reads again on unlock', { timeout: 300000 }, async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-locked-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = new Set();
  const mac = async (name) => { const s = new CollabService({ dataDir: path.join(root, `${name}-userdata`, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }); running.add(s); return s.start(); };
  t.after(async () => { for (const s of running) await s.close().catch(() => {}); await testnet.destroy(); await fs.rm(root, { recursive: true, force: true }); });
  let a = await mac('alice'), b = await mac('bob'), c = await mac('carol');
  const home = path.join(root, 'Field'); await fs.mkdir(home);
  const { id } = await a.createShared({ root: home, name: 'Field', alias: 'Alice' });
  const enter = async (svc, name) => { const dir = path.join(root, name); await fs.mkdir(dir); await svc.join({ invite: await a.invite(id), root: dir, alias: name }); };
  await enter(b, 'Bob'); await enter(c, 'Carol');
  await step(1, () => [a, b, c].every((m) => m.live(id).roster.list().length === 3));
  await scope.ensure(a.live(id));
  const heal = () => { for (const m of [a, b, c]) healAreas(m.live(id)); return [b, c].every((m) => areas.openKey(m.live(id).docs.index, areas.everyoneArea(m.live(id).permissions), 0, m.live(id).device)); };
  await step(2, heal);
  const fileId = a.live(id).docs.add('Plan.md', 'text');
  (await a.live(id).docs.text(fileId)).getText('body').insert(0, 'the quiet plan');
  for (const m of [b, c]) await step(3, async () => (await m.live(id).docs.text(fileId)).getText('body').toString() === 'the quiet plan');

  // On disk the note's words are sealed, on the author's computer and on a member's.
  for (const [name, m] of [['alice', a], ['bob', b]]) {
    const store = m.live(id).docs.store; // the current permission generation's own store
    await until(async () => (await fs.readFile(path.join(store.dir, 'docs', `${fileId}.ylog`)).catch(() => Buffer.alloc(0))).length > 0);
    const raw = await fs.readFile(path.join(store.dir, 'docs', `${fileId}.ylog`));
    assert.ok(raw.length > 0 && !raw.includes('quiet plan'), `${name}: no words in the log`);
  }

  // Bob locks: the vault comes back as a relay.
  const before = b.live(id);
  assert.deepEqual(await b.setContentLocked(true), [id]);
  const locked = b.live(id);
  assert.notEqual(locked, before, 'a new object: nothing of the readable one is kept');
  await step(4, () => locked.permissions.ready);
  assert.equal(serving.engaged(locked), true);
  assert.equal(locked.docs.texts.size, 0, 'no note is loaded');
  assert.equal(locked.atRest.sync(), 0, 'no content key is held for the disk');
  assert.equal(locked.bridge, undefined, 'nothing is placed in or read from the folder');
  const { transportFor } = require('../src/main/collab/areaTransport');
  assert.throws(() => transportFor(locked).seal(fileId, Buffer.from(Y.encodeStateAsUpdate(new Y.Doc()))), /do not hold the key/);

  // Carol is away; Alice edits; Alice goes away too. Only the locked computer holds the edit.
  await c.close(); running.delete(c);
  const sv = require('../src/main/collab/seqVector');
  const alice = a.live(id).device.publicKey.toString('hex');
  const seqBefore = sv.vectorOf(a.live(id).runtime.evidence.records(fileId))[alice] || 0;
  (await a.live(id).docs.text(fileId)).getText('body').insert(14, ', revised');
  // Alice signs the edit a moment after typing it: wait for her record of it, or the comparison below holds trivially.
  await step(5, () => sv.vectorOf(a.live(id).runtime.evidence.records(fileId))[alice] > seqBefore);
  await step(6, () => sv.vectorOf(locked.runtime.evidence.records(fileId))[alice] >= sv.vectorOf(a.live(id).runtime.evidence.records(fileId))[alice]);
  assert.equal(locked.docs.texts.size, 0, 'it received the edit without opening it');
  for (const { payload } of locked.runtime.evidence.records(fileId)) assert.ok(!payload.includes('revised'));
  await a.close(); running.delete(a);

  // Carol comes back and gets the edit from the locked computer alone.
  c = await mac('carol');
  await step(7, async () => c.live(id) && (await c.live(id).docs.text(fileId)).getText('body').toString() === 'the quiet plan, revised');

  // Unlock: the vault reopens readable and holds what it relayed.
  assert.deepEqual(await b.setContentLocked(false), [id]);
  const open = b.live(id);
  assert.equal(serving.engaged(open), false);
  await step(8, async () => open.permissions.ready && (await open.docs.text(fileId)).getText('body').toString() === 'the quiet plan, revised');
});
