'use strict';
/* Goal plans: saved whole from the page, but a set's key and its attempts are this process's alone;
   reminders go out once each, and a problem set past its date without a pass is failed. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GoalStore, deadline, publicPlan, insideVault, attachChosen } = require('../src/main/goals/store.js');
const { Reminders, when } = require('../src/main/goals/reminders.js');

async function fresh() {
  return new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-goals-')));
}

test('a date alone falls due at the end of that day; a time, at that time', () => {
  assert.equal(new Date(deadline('2026-10-01')).getHours(), 23);
  assert.equal(new Date(deadline('2026-10-01T09:30')).getMinutes(), 30);
  assert.equal(deadline('next week'), null);
});

test('a plan is cleaned, stored atomically and read back after a restart', async () => {
  const store = await fresh();
  const saved = await store.save({ title: '  Move to Leeds ', points: true, remind: [60, 1440, 60, -5],
    children: [{ title: 'Find a flat', due: '2026-11-01', status: 'done', children: [{ title: '', kind: 'weird' }] }] });
  assert.equal(saved.title, 'Move to Leeds');
  assert.deepEqual(saved.remind, [1440, 60]);
  const [branch] = saved.children;
  assert.ok(branch.completedAt);
  assert.equal(branch.children[0].title, 'Untitled goal');
  assert.equal(branch.children[0].kind, 'task');
  const again = new GoalStore(path.dirname(store.dir));
  assert.equal((await again.list())[0].children[0].title, 'Find a flat');
  assert.deepEqual((await fs.readdir(path.join(store.dir, 'plans'))).filter((n) => n.endsWith('.tmp')), []);
});

test('the page can neither see an unanswered key nor grade itself', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'Study', children: [{ title: 'Quiz', kind: 'problems' }] });
  const id = plan.children[0].id;
  await store.update(plan.id, (p) => {
    p.children[0].set = { id: 's', problems: [{ id: 'q1', type: 'choice', prompt: 'Pick', choices: ['a', 'b'], answer: 1, explanation: 'b' }] };
  });
  const seen = (await store.list())[0].children[0];
  assert.deepEqual(seen.set.problems[0], { id: 'q1', type: 'choice', prompt: 'Pick', choices: ['a', 'b'] });
  // The page saves back what it saw, claiming a pass: the key and the status survive untouched.
  await store.save({ ...(await store.list())[0], children: [{ ...seen, status: 'done', attempts: [{ pass: true }], set: null }] });
  const stored = (await store.raw(plan.id)).children[0];
  assert.equal(stored.id, id);
  assert.equal(stored.status, 'open');
  assert.equal(stored.set.problems[0].answer, 1);
  assert.deepEqual(stored.attempts, []);
  assert.equal(publicPlan(await store.raw(plan.id)).children[0].set.problems[0].answer, undefined);
});

test('materials are vault paths, cleaned: no absolute or climbing paths, no duplicates', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'Study', children: [{ title: 'Read', materials: [
    { path: 'Biology/Enzymes.md', vault: '/v' }, { path: 'Biology/Enzymes.md', vault: '/v' },
    { path: '/etc/passwd', vault: '/v' }, { path: '../outside.md', vault: '/v' }, { path: 'Papers/Kinetics.pdf', vault: '/v', name: 'Kinetics' },
  ] }] });
  assert.deepEqual(plan.children[0].materials, [
    { path: 'Biology/Enzymes.md', name: 'Enzymes.md', vault: '/v' },
    { path: 'Papers/Kinetics.pdf', name: 'Kinetics', vault: '/v' },
  ]);
});

test('files picked for a goal are kept only if they are inside the vault', () => {
  assert.deepEqual(insideVault('/v/My Vault', ['/v/My Vault/Notes/A.md', '/v/My Vault/B.pdf', '/v/Other/C.md', '/v/My Vault']),
    { paths: ['Notes/A.md', 'B.pdf'], outside: 2 });
});

test('an outside file is attached only by the main process; the page may keep or drop it, never add one', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'P', children: [{ title: 'G', materials: [{ path: '/Applications/Calculator.app', external: true }] }] });
  assert.deepEqual(plan.children[0].materials, []);
  const id = plan.children[0].id;
  assert.equal(await store.attachExternal(plan.id, id, ['/Users/me/Desktop/Budget.xlsx', '/Users/me/Desktop/Budget.xlsx']), 1);
  const seen = (await store.list())[0];
  assert.deepEqual(seen.children[0].materials, [{ path: '/Users/me/Desktop/Budget.xlsx', name: 'Budget.xlsx', external: true }]);
  await store.save(seen);
  assert.equal((await store.raw(plan.id)).children[0].materials.length, 1);
  await store.save({ ...seen, children: [{ ...seen.children[0], materials: [] }] });
  assert.deepEqual((await store.raw(plan.id)).children[0].materials, []);
});

test('chosen files (picker or Finder): vault ones go back to the page, outside ones are attached here', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'P', children: [{ title: 'G' }] });
  const id = plan.children[0].id;
  const out = await attachChosen(store, '/v', plan.id, id, ['/v/Notes/A.md', '/elsewhere/Budget.xlsx']);
  assert.deepEqual(out.paths, ['Notes/A.md']);
  assert.equal(out.external, 1);
  assert.deepEqual(out.plan.children[0].materials, [{ path: '/elsewhere/Budget.xlsx', name: 'Budget.xlsx', external: true }]);
  const noVault = await attachChosen(store, null, plan.id, id, ['/v/Notes/A.md']);
  assert.deepEqual([noVault.paths, noVault.external], [[], 1]);
});

test('a removed plan is kept aside, not deleted', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'Gone' });
  assert.equal(await store.remove(plan.id), true);
  assert.deepEqual(await store.list(), []);
  assert.equal((await fs.readdir(path.join(store.dir, 'removed'))).length, 1);
});

test('reminders go out once per lead, the most urgent when several are due together', async () => {
  const store = await fresh();
  const now = new Date(2026, 9, 1, 12, 0).getTime();
  await store.save({ title: 'Life', remind: [1440, 60, 0], children: [
    { title: 'Call the bank', due: '2026-10-01T12:30' },
    { title: 'Renew passport', due: '2026-09-30' },
    { title: 'Done already', due: '2026-09-01', status: 'done' },
  ] });
  const sent = [];
  let badge = null;
  const r = new Reminders({ store, notify: (n) => sent.push(n), badge: (n) => { badge = n; }, now: () => now });
  await r.check();
  assert.deepEqual(sent.map((n) => [n.title, n.body]), [
    ['Call the bank', 'Life · due in 30 min'],
    ['Renew passport', 'Life · overdue'],
  ]);
  assert.equal(badge, 1);
  await r.check();
  assert.equal(sent.length, 2);
});

test('coming back after a while gives one summary, not a burst', async () => {
  const store = await fresh();
  const now = new Date(2026, 9, 10, 9, 0).getTime();
  await store.save({ title: 'Plan', children: [1, 2, 3].map((n) => ({ title: `Goal ${n}`, due: '2026-10-02' })) });
  const sent = [];
  await new Reminders({ store, notify: (n) => sent.push(n), now: () => now }).check({ launch: true });
  assert.deepEqual(sent, [{ title: 'While you were away', body: '3 overdue or missed', planId: null, nodeId: null }]);
});

test('a problem set past its date without a pass is failed, the miss on record', async () => {
  const store = await fresh();
  const plan = await store.save({ title: 'Study', children: [{ title: 'Quiz 1', kind: 'problems', due: '2026-10-01' }] });
  let changed = 0;
  const sent = [];
  const r = new Reminders({ store, notify: (n) => sent.push(n), changed: () => { changed += 1; }, now: () => new Date(2026, 9, 3).getTime() });
  await r.check();
  const node = (await store.raw(plan.id)).children[0];
  assert.equal(node.status, 'failed');
  assert.equal(node.attempts[0].missed, true);
  assert.equal(changed, 1);
  assert.match(sent[0].body, /marked failed/);
});

test('deadlines in words', () => {
  const now = 0;
  assert.equal(when(30 * 60000, now), 'in 30 min');
  assert.equal(when(60 * 60000, now), 'in 1 hour');
  assert.equal(when(5 * 3600000, now), 'in 5 hours');
  assert.equal(when(26 * 3600000, now), 'tomorrow');
  assert.equal(when(4 * 86400000, now), 'in 4 days');
});

test('a goal with a date and no time is reminded at 9:00 the day before and on the day, never at night', async () => {
  const store = await fresh();
  await store.save({ title: 'Thesis', remind: [1440, 60, 0], children: [{ title: 'Submit draft', due: '2026-10-06' }] });
  const sent = [];
  let now = new Date(2026, 9, 5, 8, 59).getTime();
  const r = new Reminders({ store, notify: (n) => sent.push(n), now: () => now });
  await r.check();
  assert.equal(sent.length, 0, 'not before 9:00 the day before');
  now = new Date(2026, 9, 5, 9, 0).getTime(); await r.check();
  now = new Date(2026, 9, 5, 23, 0).getTime(); await r.check();
  assert.deepEqual(sent.map((n) => n.body), ['Thesis · due tomorrow'], 'nothing in the night');
  now = new Date(2026, 9, 6, 9, 0).getTime(); await r.check();
  now = new Date(2026, 9, 6, 23, 0).getTime(); await r.check();
  assert.deepEqual(sent.map((n) => n.body), ['Thesis · due tomorrow', 'Thesis · due today']);
  now = new Date(2026, 9, 7, 0, 5).getTime(); await r.check();
  assert.equal(sent.at(-1).body, 'Thesis · overdue');
});
