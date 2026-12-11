'use strict';
/*
 * Plans and reminders shared through a shared vault: the format in its index document
 * (collab/agenda.js), the goal and reminder stores reading through sharedAgenda.js, and what
 * stays one person's. The two-Mac version, over a real DHT, is in sharedAgendaSync.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const agenda = require('../src/main/collab/agenda');
const { SharedAgenda } = require('../src/main/sharedAgenda');
const { GoalStore, walk } = require('../src/main/goals/store');
const { ReminderStore, ReminderClock } = require('../src/main/reminders');
const { validateRoots } = require('../src/main/collab/rosterPermissions');

const MIN = 60000;
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'integra-shared-agenda-'));
const sync = (a, b) => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); };

/** A shared vault as sharedAgenda.js sees one: its index document and its permissions. */
function fakeVault(id, root, doc = new Y.Doc()) {
  const shared = new EventEmitter();
  Object.assign(shared, { id, root, docs: { index: doc }, permissions: { ready: true, busy: false, locked: false } });
  return shared;
}
function fakeService(shared, { alias = 'Alice', name = 'Book club' } = {}) {
  const service = new EventEmitter();
  service.open = new Map([[shared.id, { shared }]]);
  service.live = (id) => service.open.get(id)?.shared || null;
  service.forRoot = async (root) => (root === shared.root ? shared.id : null);
  service.registry = { read: async () => ({ alias, vaults: { [shared.id]: { name, root: shared.root } } }) };
  return service;
}
async function setup(options = {}) {
  const root = dir();
  const shared = fakeVault('v1', root, options.doc);
  const source = new SharedAgenda();
  source.attach(fakeService(shared, options));
  await new Promise((r) => setTimeout(r, 10));
  const goals = new GoalStore(dir());
  goals.useShared(source);
  return { root, shared, source, goals, vault: await source.forRoot(root) };
}
const plan = (root) => ({
  title: 'Spring fair', remind: [60],
  children: [
    { title: 'Book the hall', due: '2026-11-01', materials: [{ path: 'Fair/Hall.md', vault: root }] },
    { title: 'Stalls', children: [{ title: 'Cakes' }, { title: 'Books' }] },
    { title: 'Quiz the volunteers', kind: 'problems' },
  ],
});

test('a plan shared with the vault is the same plan for everyone, and its ticks are the group’s', async () => {
  const { root, goals, shared, vault } = await setup();
  const mine = await goals.save(plan(root));
  const moved = await goals.share(mine.id, vault);
  // A file from outside the vault, attached through the picker: it opens only on Alice's Mac.
  assert.equal(await goals.attachExternal(mine.id, moved.children[0].id, ['/Users/me/quote.pdf']), 1);
  assert.equal(moved.shared.name, 'Book club');
  assert.equal(moved.shared.by, 'Alice');
  assert.equal((await goals.list()).length, 1, 'the private copy is gone; one plan, now shared');

  // Bob's Mac: a second document with the same history, and his own store.
  const bobDoc = new Y.Doc();
  sync(shared.docs.index, bobDoc);
  const bob = await setup({ doc: bobDoc, alias: 'Bob' });
  const seen = (await bob.goals.list())[0];
  assert.equal(seen.title, 'Spring fair');
  assert.deepEqual(seen.children.map((n) => n.title), ['Book the hall', 'Stalls', 'Quiz the volunteers']);
  assert.deepEqual(seen.children[1].children.map((n) => n.title), ['Cakes', 'Books']);
  const hall = seen.children[0];
  assert.deepEqual(hall.materials.map((m) => [m.path, m.vault]), [['Fair/Hall.md', bob.root]], 'vault notes travel, Alice’s outside file does not');

  // Bob ticks the hall; Alice renames the cakes at the same time. Both stick.
  hall.status = 'done';
  await bob.goals.save(seen);
  const alices = (await goals.list())[0];
  alices.children[1].children[0].title = 'Cakes and tea';
  await goals.save(alices);
  sync(shared.docs.index, bobDoc);
  for (const store of [goals, bob.goals]) {
    const p = (await store.list())[0];
    assert.equal(p.children[0].status, 'done');
    assert.equal(p.children[0].doneBy, 'Bob', 'a group plan says who finished what');
    assert.equal(p.children[1].children[0].title, 'Cakes and tea');
  }
  const again = (await goals.list())[0];
  assert.ok(again.children[0].materials.some((m) => m.external), 'Alice still has her outside file');

  // Unticked by Alice: open again for everyone, and nobody is named.
  again.children[0].status = 'open';
  await goals.save(again);
  sync(shared.docs.index, bobDoc);
  const reopened = (await bob.goals.list())[0].children[0];
  assert.deepEqual([reopened.status, reopened.doneBy], ['open', '']);
});

test('problem sets, attempts and folding stay each person’s; a locked vault refuses only shared changes', async () => {
  const { root, goals, shared, vault } = await setup();
  const { id } = await goals.save(plan(root));
  await goals.share(id, vault);
  const key = { id: 'k1', created: 1, difficulty: 'standard', problems: [{ id: 'q1', type: 'numeric', prompt: '2+2', answer: 4, tolerance: 0 }] };
  await goals.update(id, (p) => {
    const quiz = p.children[2];
    quiz.set = key;
    quiz.attempts.push({ id: 'a1', at: 5, pass: true, score: 1, total: 1, disputes: [] });
    quiz.status = 'done';
    p.children[1].collapsed = true;
  });
  const raw = JSON.stringify([...shared.docs.index.getMap('plans').values()]);
  assert.ok(!raw.includes('2+2') && !raw.includes('"a1"'), 'no question, key or attempt in the vault');
  const p = await goals.raw(id);
  assert.equal(p.children[2].status, 'done');
  assert.equal(p.children[1].collapsed, true);

  // Restarted: the personal parts come back from this Mac's own file.
  const restarted = new GoalStore(path.dirname(goals.dir));
  restarted.useShared(goals.source);
  assert.equal((await restarted.raw(id)).children[2].attempts.length, 1);

  shared.permissions.locked = true;
  await goals.update(id, (q) => { q.children[2].attempts.push({ id: 'a2', at: 6, pass: true, score: 1, total: 1, disputes: [] }); });
  const edit = await goals.raw(id);
  edit.title = 'Autumn fair';
  await assert.rejects(goals.save(edit), /locked/);
  assert.equal((await goals.raw(id)).title, 'Spring fair');
});

test('a member removing a shared plan removes it for everyone', async () => {
  const { root, goals, shared, vault } = await setup();
  const { id } = await goals.save(plan(root));
  await goals.share(id, vault);
  await goals.remove(id);
  assert.deepEqual(await goals.list(), []);
  assert.equal(shared.docs.index.getMap('plans').size, 0);
});

test('goals whose parent vanished, or a parent that missed them, are still shown', () => {
  const doc = new Y.Doc();
  const map = doc.getMap('plans');
  map.set('p:abcd', { title: 'T', roots: ['g001'] });
  map.set('n:abcd:g001', { title: 'Listed', parent: null, children: [] });
  map.set('n:abcd:g002', { title: 'Missed by its parent', parent: 'g001', children: [] });
  map.set('n:abcd:g003', { title: 'Parent removed', parent: 'gone', children: [] });
  map.set('n:abcd:g004', { title: '<script>', kind: 'rm -rf', status: 'pwned', due: 'soon', materials: [{ path: '../../etc/passwd' }, { path: 'ok.md' }] });
  const [p] = agenda.readPlans(doc, { root: '/r' });
  assert.deepEqual(p.children.map((n) => n.title), ['Listed', 'Parent removed', '<script>']);
  assert.deepEqual(p.children[0].children.map((n) => n.title), ['Missed by its parent']);
  const odd = p.children[2];
  assert.deepEqual([odd.kind, odd.status, odd.due, odd.materials.map((m) => m.path)], ['task', 'open', null, ['ok.md']]);
});

test('what arrives is bounded, malformed entries are refused, and lockdown freezes them', () => {
  const before = new Y.Doc(), after = new Y.Doc();
  after.getMap('plans').set('p:abcd', { title: 'fine' });
  agenda.validateAgenda(before, after);
  validateRoots(after);
  assert.throws(() => agenda.validateAgenda(before, after, { locked: true }), /locked/);
  const bad = new Y.Doc();
  bad.getMap('plans').set('../x', { title: 'x' });
  assert.throws(() => agenda.validateAgenda(before, bad), /Invalid/);
  const big = new Y.Doc();
  big.getMap('plans').set('p:abcd', { note: 'x'.repeat(agenda.ENTRY_BYTES) });
  assert.throws(() => agenda.validateAgenda(before, big), /too large/);
  const nested = new Y.Doc();
  nested.getMap('reminders').set('00000000-0000-4000-8000-000000000000', 'just text');
  assert.throws(() => agenda.validateAgenda(before, nested), /Invalid/);
  const junk = new Y.Doc();
  junk.getMap('other');
  junk.getMap('other').set('a', 1);
  assert.throws(() => validateRoots(junk), /Unexpected/);
});

test('a permission checkpoint keeps the vault’s plans and reminders', async () => {
  const { captureCheckpoint } = require('../src/main/collab/checkpoints');
  const { VaultDocs } = require('../src/main/collab/docs');
  const docs = new VaultDocs({ store: null, vaultId: 'v' });
  docs.index.getMap('plans').set('p:abcd', { title: 'kept' });
  docs.index.getMap('reminders').set('00000000-0000-4000-8000-000000000000', { text: 'kept', at: 1 });
  let bytes = null;
  await captureCheckpoint(docs, { put: async (b) => { bytes ??= b; return { hash: 'h', size: b.length }; } });
  const restored = new Y.Doc();
  Y.applyUpdate(restored, bytes);
  assert.equal(restored.getMap('plans').get('p:abcd').title, 'kept');
  assert.equal(restored.getMap('reminders').size, 1);
});

test('a reminder for everyone reaches each member once; clearing is yours, cancelling is everyone’s', async () => {
  let now = 1_000_000;
  const { shared, source } = await setup();
  const alice = new ReminderStore(dir(), { now: () => now });
  alice.useShared(source);
  await alice.add({ text: 'Set up the stalls', at: now + 5 * MIN, vault: 'v1' });
  await alice.add({ text: 'Just mine', at: now + 6 * MIN });
  const listed = await alice.list();
  assert.deepEqual(listed.map((r) => [r.text, Boolean(r.shared)]), [['Set up the stalls', true], ['Just mine', false]]);
  assert.equal(listed[0].by, 'Alice');

  const bobDoc = new Y.Doc();
  sync(shared.docs.index, bobDoc);
  const bobSide = await setup({ doc: bobDoc, alias: 'Bob' });
  const bob = new ReminderStore(dir(), { now: () => now });
  bob.useShared(bobSide.source);
  assert.deepEqual((await bob.list()).map((r) => r.text), ['Set up the stalls'], 'Bob gets the group’s, not Alice’s own');

  const sent = [];
  const clock = new ReminderClock({ store: bob, now: () => now, notify: (n) => sent.push(n) });
  now += 5 * MIN;
  await clock.check(); await clock.check(); clock.stop();
  assert.deepEqual(sent.map((n) => [n.title, n.body]), [['Reminder · Book club', 'Set up the stalls']]);
  await bob.clearShown();
  assert.deepEqual(await bob.list(), []);
  assert.equal((await alice.list()).length, 2, 'Bob clearing his list leaves Alice’s');

  await alice.remove(listed[0].id);
  sync(shared.docs.index, bobDoc);
  assert.equal(bobDoc.getMap('reminders').size, 0, 'cancelled for everyone');
});

test('someone who joins later is not sent a burst of the group’s old reminders', async () => {
  let now = 1_000_000;
  const { source } = await setup();
  const store = new ReminderStore(dir(), { now: () => now });
  store.useShared(source);
  await store.add({ text: 'Long ago', at: now + MIN, vault: 'v1' });
  const late = new ReminderStore(dir(), { now: () => now + 3 * 24 * 60 * MIN });
  late.useShared(source);
  assert.deepEqual(await late.takeDue(), []);
  assert.equal((await late.list())[0].fired, true, 'listed as shown');
});

test('only shared vaults may hold shared plans; a walk of a shared plan is an ordinary walk', async () => {
  const { root, goals } = await setup();
  const { id } = await goals.save(plan(root));
  await assert.rejects(goals.share(id, { id: 'nope', name: 'x', root: '/x' }), /not running/);
  assert.equal([...walk((await goals.raw(id)).children)].length, 5);
});

test('a page that had not caught up does not undo a member’s change, nor remove a goal they added', async () => {
  const { root, goals, shared, vault } = await setup();
  const { id } = await goals.save(plan(root));
  await goals.share(id, vault);
  const page = (await goals.list())[0]; // what Alice's page holds
  let drift = 0;
  goals.onDrift = () => { drift += 1; };

  // Meanwhile Bob ticks the hall and adds a goal; Alice's page has not refreshed.
  const bobDoc = new Y.Doc();
  sync(shared.docs.index, bobDoc);
  const bob = await setup({ doc: bobDoc, alias: 'Bob' });
  const his = (await bob.goals.list())[0];
  his.children[0].status = 'done';
  his.children.push({ title: 'Hire a van' });
  await bob.goals.save(his);
  sync(shared.docs.index, bobDoc);

  // Alice edits something else on her stale copy and saves it.
  page.children[1].title = 'Stalls and tables';
  await goals.save(page);
  const now = await goals.raw(id);
  assert.equal(now.children[0].status, 'done', 'Bob’s tick stands');
  assert.equal(now.children[0].doneBy, 'Bob');
  assert.ok(now.children.some((n) => n.title === 'Hire a van'), 'Bob’s new goal stands');
  assert.equal(now.children[1].title, 'Stalls and tables', 'and Alice’s edit is kept');
  assert.equal(drift, 1, 'her page is told it is behind');

  // Once refreshed, her next save is an ordinary one, and dropping a goal she saw removes it.
  const fresh = (await goals.list())[0];
  fresh.children = fresh.children.filter((n) => n.title !== 'Hire a van');
  await goals.save(fresh);
  assert.ok(!(await goals.raw(id)).children.some((n) => n.title === 'Hire a van'));
  assert.equal(drift, 1);
});
