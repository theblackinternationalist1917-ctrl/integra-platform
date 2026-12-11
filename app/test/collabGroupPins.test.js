'use strict';
/*
 * General Pins (collab/groupPins.js): notes pinned for everyone in a shared vault. Administrators pin
 * and unpin; members pin only when the vault's signed permissions allow it, and never unpin — checked
 * as updates arrive; synced between two "computers" over a real HyperDHT (a local testnet on 127.0.0.1).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Y = require('yjs');
const createTestnet = require('hyperdht/testnet');
const groupPins = require('../src/main/collab/groupPins');
const { readPolicy } = require('../src/main/collab/permissions');
const { CollabService } = require('../src/main/collab/service');

const id = () => crypto.randomBytes(16).toString('hex');
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };

test('administrators pin and unpin; members pin only when allowed, and never unpin', () => {
  const doc = new Y.Doc(), note = id(), live = new Set([note]);
  const before = copy(doc);
  groupPins.pin(doc, note, { by: 'Bob', live });
  assert.throws(() => groupPins.validatePins(before, doc, { live }), /pin a note/);
  groupPins.validatePins(before, doc, { canPin: true, live });
  groupPins.validatePins(before, doc, { isAdmin: true, live });
  assert.deepEqual(groupPins.readPins(doc).map((p) => [p.id, p.by]), [[note, 'Bob']]);

  // Pinned again by someone else (two at once, say): accepted from anyone who may pin.
  const again = copy(doc);
  groupPins.pin(again, note, { by: 'Carol', live });
  groupPins.validatePins(doc, again, { canPin: true, live });
  assert.throws(() => groupPins.validatePins(doc, again, { live }), /pin a note/);

  const unpinned = copy(doc);
  groupPins.unpin(unpinned, note);
  assert.throws(() => groupPins.validatePins(doc, unpinned, { canPin: true, live }), /unpin/);
  groupPins.validatePins(doc, unpinned, { isAdmin: true, live });
  // A pin of a note that is gone may be cleared by anyone.
  groupPins.validatePins(doc, unpinned, { live: new Set() });
});

test('malformed pins, too many pins, and any change in lockdown are refused', () => {
  const doc = new Y.Doc(), note = id(), live = new Set([note]);
  const bad = copy(doc);
  bad.getMap('pins').set(note, { at: Date.now(), by: 'Bob', extra: 1 });
  assert.throws(() => groupPins.validatePins(doc, bad, { canPin: true, live }), /Invalid/);
  const badKey = copy(doc);
  badKey.getMap('pins').set('../x', { at: Date.now(), by: 'Bob' });
  assert.throws(() => groupPins.validatePins(doc, badKey, { canPin: true, live }), /Invalid/);

  const locked = copy(doc);
  groupPins.pin(locked, note, { by: 'Bob', live });
  assert.throws(() => groupPins.validatePins(doc, locked, { isAdmin: true, live, locked: true }), /locked/);

  const full = new Y.Doc(), ids = Array.from({ length: groupPins.MAX_PINS }, id), all = new Set(ids);
  for (const fileId of ids) groupPins.pin(full, fileId, { by: 'Bob', live: all });
  const extra = id();
  assert.throws(() => groupPins.pin(full, extra, { by: 'Bob', live: new Set([...all, extra]) }), /At most/);
  // One past the list (two members pinning at once) is taken from a member; twice the list is not.
  const over = copy(full);
  over.getMap('pins').set(extra, { at: Date.now(), by: 'Bob' });
  groupPins.validatePins(full, over, { canPin: true, live: new Set([...all, extra]) });
  const flood = copy(full), more = Array.from({ length: groupPins.MAX_PINS + 1 }, id);
  for (const fileId of more) flood.getMap('pins').set(fileId, { at: Date.now(), by: 'Bob' });
  assert.throws(() => groupPins.validatePins(full, flood, { canPin: true, live: new Set([...all, ...more]) }), /full/);

  // When a pinned note is gone, a new pin takes its place — and anyone may make that change.
  const gone = new Set(ids.slice(1)).add(extra), roomy = copy(full);
  groupPins.pin(roomy, extra, { by: 'Bob', live: gone });
  groupPins.validatePins(full, roomy, { canPin: true, live: gone });
  assert.equal(groupPins.readPins(roomy).length, groupPins.MAX_PINS);
  assert.ok(!groupPins.readPins(roomy).some((p) => p.id === ids[0]));
});

test('only an administrator renames General Pins; a cleared name goes back to the usual one', () => {
  const doc = new Y.Doc(), named = copy(doc);
  groupPins.rename(named, '  Reading   list ');
  assert.equal(groupPins.readTitle(named), 'Reading list');
  assert.throws(() => groupPins.validatePins(doc, named, { canPin: true }), /rename/);
  groupPins.validatePins(doc, named, { isAdmin: true });
  assert.throws(() => groupPins.validatePins(doc, named, { isAdmin: true, locked: true }), /locked/);
  const odd = copy(doc);
  odd.getMap('pins').set('title', { name: 'x'.repeat(200) });
  assert.throws(() => groupPins.validatePins(doc, odd, { isAdmin: true }), /Invalid/);
  const cleared = copy(named);
  groupPins.rename(cleared, '');
  assert.equal(groupPins.readTitle(cleared), '');
  // The name is carried into a permission checkpoint with the pins, and is not counted as one.
  const fresh = new Y.Doc();
  groupPins.copyPins(named, fresh);
  assert.equal(groupPins.readTitle(fresh), 'Reading list');
  assert.deepEqual(groupPins.readPins(fresh), []);
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Problems a shared vault reported (the service's 'problem' event), shown when a wait times out.
const problems = [];
const services = [];
const record = (service) => { services.push(service); service.on('problem', (id, e) => /permissions are not ready/.test(e?.message) || problems.push(`${new Date().toISOString()} ${e?.stack?.split('\n').slice(0, 3).join(' | ') || e}`)); };
// Each service's permission state and, per peer, its checkpoint requests: what a stalled wait was stuck on.
const short = (h) => (h ? String(h).slice(0, 8) : h);
const states = () => services.flatMap((s, n) => [...s.open.values()].map(({ shared }) => {
  const p = shared.permissions;
  const peers = [...shared.peers].map((peer) => { const q = peer.policy; return `{authed:${peer.authed} closed:${peer.closed} remote:${short(q.remote)} want:${short(q.want)} requests:[${[...q.requests].map(short)}] deferred:[${[...q.deferred].map(short)}] provided:${q.provided.size}}`; });
  return `service ${n}: ready:${p.ready} busy:${p.busy} locked:${p.locked} hash:${short(p.hash)} cut:${short(p.cut?.index?.hash)} peers:${peers.join(' ')}`;
}));
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}\nStates:\n${(() => { try { return states().join('\n'); } catch (e) { return `(unreadable: ${e.message})`; } })()}${problems.length ? `\nShared-vault problems meanwhile (last 8):\n${problems.slice(-8).join('\n')}` : ''}`);
    await delay(50);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('members pin once allowed; pins and the setting survive a permission change; only administrators unpin', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-pins-sync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const start = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
    running.push(service);
    return service;
  };
  const alice = await start('alice'), bob = await start('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const aliceRoot = path.join(base, 'Committee');
  await fs.mkdir(aliceRoot);
  await fs.writeFile(path.join(aliceRoot, 'Agenda.md'), '# Agenda\n');
  const { id: vaultId, invite } = await alice.createShared({ root: aliceRoot, name: 'Committee', alias: 'Alice' });
  await bob.join({ invite, root: path.join(base, 'Bob committee'), alias: 'Bob' });
  const ready = (s) => s.live(vaultId)?.permissions.ready && !s.live(vaultId).permissions.busy;
  await until(() => ready(alice) && ready(bob) && alice.live(vaultId).online().length > 0);
  await until(() => bob.live(vaultId).docs.byPath().size > 0);
  await delay(300);
  const paths = (s) => {
    const shared = s.live(vaultId), layout = shared.docs.layout();
    return groupPins.readPins(shared.docs.index).filter((p) => layout.has(p.id)).map((p) => layout.get(p.id));
  };

  // Bob, a member, may not pin until Alice allows it: his pin is refused by her computer.
  let bobShared = bob.live(vaultId);
  const note = bobShared.docs.byPath().get('agenda.md'), live = () => new Set(bob.live(vaultId).docs.live().map(([fileId]) => fileId));
  assert.ok(note);
  assert.equal(bobShared.permissions.isAdmin(), false);
  assert.equal(alice.live(vaultId).permissions.memberPins, false);
  const attempt = (s) => {
    const shared = s.live(vaultId), trial = copy(shared.runtime.acceptedIndex), sv = Y.encodeStateVector(trial);
    groupPins.pin(trial, note, { by: 'Bob', live: live() });
    return Y.encodeStateAsUpdate(trial, sv);
  };
  const bobKey = bobShared.device.publicKey.toString('hex');
  assert.throws(() => alice.live(vaultId).runtime.validateIndex({ author: bobKey }, attempt(alice)), /pin a note/);

  const headOf = () => [...alice.live(vaultId).permissions.heads.values()][0];
  const verify = (head) => readPolicy(head, alice.live(vaultId).permissions.roles, { vault: vaultId, adminPublicKey: alice.live(vaultId).adminPublicKey });
  const before = headOf();
  assert.equal(before.memberPins, undefined); // off: the policy is signed exactly as before the setting existed
  verify(before);
  assert.throws(() => verify({ ...before, memberPins: true }), /administrator|Invalid/);

  await alice.setMemberPins(vaultId, true);
  await until(() => ready(bob) && bob.live(vaultId).permissions.memberPins && ready(alice));
  const allowed = headOf(), { memberPins: _on, ...stripped } = allowed;
  assert.equal(allowed.memberPins, true);
  verify(allowed);
  assert.throws(() => verify(stripped), /administrator|Invalid/);
  assert.throws(() => verify({ ...allowed, memberPins: false }), /Invalid/);
  bobShared = bob.live(vaultId);
  groupPins.pin(bobShared.docs.index, note, { by: 'Bob', live: live() });
  await until(() => paths(alice).includes('Agenda.md'));

  // Another permission change (a new checkpoint) keeps the pin, and the setting.
  await alice.setLocked(vaultId, true);
  await until(() => bob.live(vaultId).permissions.locked && ready(bob), 60000);
  await alice.setLocked(vaultId, false);
  await until(() => !bob.live(vaultId).permissions.locked && ready(bob) && ready(alice), 60000);
  assert.deepEqual(paths(bob), ['Agenda.md']);
  assert.deepEqual(paths(alice), ['Agenda.md']);
  assert.equal(bob.live(vaultId).permissions.memberPins, true);

  // Bob's unpin, made on his copy, is refused by Alice's computer: he is not an administrator.
  const aliceShared = alice.live(vaultId), trial = copy(aliceShared.runtime.acceptedIndex);
  const sv = Y.encodeStateVector(trial);
  groupPins.unpin(trial, note);
  const payload = Y.encodeStateAsUpdate(trial, sv);
  const aliceKey = aliceShared.device.publicKey.toString('hex');
  assert.throws(() => aliceShared.runtime.validateIndex({ author: bobKey }, payload), /administrator/);
  aliceShared.runtime.validateIndex({ author: aliceKey }, payload);

  // Alice, the creator, unpins; Bob sees it go.
  groupPins.unpin(alice.live(vaultId).docs.index, note);
  await until(() => paths(bob).length === 0);
});
