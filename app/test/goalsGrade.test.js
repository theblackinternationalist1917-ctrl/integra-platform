'use strict';
/* Problem sets: choice and numeric answers graded by comparison, short answers by the engine;
   a failed attempt stays on record, a retake that passes completes the goal, and a disputed
   question leaves the score. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GoalStore } = require('../src/main/goals/store.js');
const { goalsAi, check, numberOf } = require('../src/main/goals/ai.js');

const SET = [
  { id: 'q1', type: 'choice', prompt: 'Pick b', choices: ['a', 'b', 'c'], answer: 1 },
  { id: 'q2', type: 'numeric', prompt: 'Half of one', answer: 0.5, tolerance: 0.01 },
  { id: 'q3', type: 'short', prompt: 'Why?', answer: 'Because', rubric: 'Says because' },
];

function fakeEngine(requests) {
  return {
    settings: async () => ({ settings: { model: 'm', key_env: 'K', base_url: 'https://x.test/v1' } }),
    credentials: async () => ({ credentials: { K: true } }),
    async request(op, args) {
      requests.push({ op, args });
      if (op === 'goals.problems') return { problems: SET.filter((q) => !args.types || args.types.includes(q.type)) };
      if (op === 'goals.grade') return { results: args.items.map((i) => ({ correct: /because/i.test(i.response), feedback: 'ok' })) };
      if (op === 'goals.plan') {
        return { plan: { title: 'P', summary: 's', branches: [{ title: 'B', summary: 'b', goals: [
          { title: 'G', detail: '', kind: 'problems', offset_days: 3, sources: ['Notes'], children: [] }] }] } };
      }
      throw new Error(op);
    },
  };
}

async function setup() {
  const store = new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grade-')));
  const requests = [];
  const vault = { isOpen: true, root: '/vault', read: async (p) => ({ content: `text of ${p}`, mtimeMs: 1727000000 + p.length }) };
  return { store, requests, ai: goalsAi({ engine: fakeEngine(requests), store, vault }) };
}

test('typed numbers: fractions, thousands, percentages', () => {
  assert.equal(numberOf('3/4'), 0.75);
  assert.equal(numberOf('1,200'), 1200);
  assert.equal(numberOf('40%'), 40);
  assert.ok(Number.isNaN(numberOf('')));
  assert.equal(check(SET[1], '1/2'), true);
  assert.equal(check(SET[1], '0.52'), false);
  assert.equal(check(SET[0], '1'), true);
  assert.equal(check({ ...SET[0], answer: 0 }, ''), false);        // blank is not choice A
  assert.equal(check({ ...SET[0], answer: 0 }, undefined), false);
  assert.equal(check(SET[2], 'x'), null);
});

test('an AI plan keeps its material and dates its goals from today', async () => {
  const { ai, store, requests } = await setup();
  const plan = await ai.plan({ request: 'Learn it', problemSets: true, passMark: 80,
    sources: [{ kind: 'note', path: 'Notes.md' }, { kind: 'text', name: 'Paper.pdf', text: 'pdf words' }] });
  assert.equal(requests[0].args.problem_sets, true);
  assert.deepEqual(requests[0].args.sources.map((s) => s.name), ['Notes', 'Paper.pdf']);
  assert.equal(plan.mode, 'ai');
  assert.equal(plan.points, true);
  assert.equal(plan.passMark, 80);
  assert.match(plan.children[0].children[0].due, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual((await store.material(plan.id)).map((s) => s.name), ['Notes', 'Paper.pdf']);
});

test('vault notes carry the path and revision they were read at; pasted text stays untied', async () => {
  const { ai, requests, store } = await setup();
  const plan = await ai.plan({ request: 'x', problemSets: true,
    sources: [{ kind: 'note', path: 'Notes.md' }, { kind: 'text', name: 'Paper.pdf', text: 'pdf words' }] });
  const sent = requests[0].args.sources;
  assert.deepEqual(sent[0], { name: 'Notes', text: 'text of Notes.md', path: 'Notes.md', revision: 'mtime:1727000008' });
  assert.deepEqual(sent[1], { name: 'Paper.pdf', text: 'pdf words' });
  const stored = await store.material(plan.id);
  assert.equal(stored[0].path, 'Notes.md');
  assert.equal(stored[0].revision, 'mtime:1727000008');    // the version the host read, not the note's fate
  assert.equal(stored[1].revision, undefined);
  assert.equal(stored[1].path, undefined);
});

test('a note the vault reports without a version rides untied, not as something it is not', async () => {
  const store = new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grade-')));
  const requests = [];
  const vault = { isOpen: true, root: '/vault', read: async (p) => ({ content: `text of ${p}` }) };
  const ai = goalsAi({ engine: fakeEngine(requests), store, vault });
  await ai.plan({ request: 'x', problemSets: true, sources: [{ kind: 'note', path: 'Notes.md' }] });
  assert.deepEqual(requests[0].args.sources[0],
    { name: 'Notes', text: 'text of Notes.md', path: 'Notes.md' });
});

test('fail, keep the attempt, retake, pass: done with both attempts listed', async () => {
  const { ai, store, requests } = await setup();
  const plan = await ai.plan({ request: 'x', sources: [{ kind: 'note', path: 'Notes.md' }] });
  const goal = plan.children[0].children[0];
  const withSet = await ai.problems(plan.id, goal.id, { count: 3 });
  assert.equal(withSet.children[0].children[0].set.problems[0].answer, undefined);
  assert.deepEqual(requests.at(-1).args.sources.map((s) => s.name), ['Notes']);

  const first = await ai.submit(plan.id, goal.id, { q1: '0', q2: '0.5', q3: 'no idea' });
  assert.equal(first.attempt.score, 1);
  assert.equal(first.attempt.pass, false);
  assert.equal(first.plan.children[0].children[0].status, 'failed');
  assert.equal(first.plan.children[0].children[0].set, null);

  await ai.problems(plan.id, goal.id, {});
  const second = await ai.submit(plan.id, goal.id, { q1: '1', q2: '1/2', q3: 'Because it is' });
  const node = second.plan.children[0].children[0];
  assert.equal(second.attempt.pass, true);
  assert.equal(node.status, 'done');
  assert.equal(node.attempts.length, 2);
  assert.equal(requests.filter((r) => r.op === 'goals.grade').length, 2);
  await assert.rejects(ai.problems(plan.id, goal.id, {}), /already complete/);
  assert.equal((await store.raw(plan.id)).children[0].children[0].attempts[1].problems[0].answer, 1);
});

test('a disputed question leaves the score and can turn a fail into a pass', async () => {
  const { ai } = await setup();
  const plan = await ai.plan({ request: 'x', passMark: 70 });
  const goal = plan.children[0].children[0];
  await ai.problems(plan.id, goal.id, {});
  const { attempt } = await ai.submit(plan.id, goal.id, { q1: '1', q2: '0.5', q3: '' });
  assert.equal(attempt.pass, false);
  const disputed = await ai.dispute(plan.id, goal.id, attempt.id, 'q3');
  assert.deepEqual([disputed.attempt.score, disputed.attempt.total, disputed.attempt.pass], [2, 2, true]);
  assert.equal(disputed.plan.children[0].children[0].status, 'done');
  await assert.rejects(ai.dispute(plan.id, goal.id, attempt.id, 'q1'), /marked wrong/);
});

test('problem sets belong to AI plans; a goal\u2019s notes in the open vault join its sources', async () => {
  const { ai, store, requests } = await setup();
  const manual = await store.save({ title: 'By hand', children: [{ title: 'Read' }] });
  await assert.rejects(ai.problems(manual.id, manual.children[0].id, {}), /drafted with AI/);
  const plan = await ai.plan({ request: 'x' });
  const goal = plan.children[0].children[0];
  goal.materials = [{ path: 'Here.md', vault: '/vault' }, { path: 'There.md', vault: '/other' }, { path: 'Paper.pdf', vault: '/vault' }];
  await store.save(plan);
  await ai.problems(plan.id, goal.id, {});
  assert.deepEqual(requests.at(-1).args.sources.map((s) => s.name), ['Here']);
});

test('an offline plan writes every set and a spare now, and a retake needs no AI', async () => {
  const { ai, store, requests } = await setup();
  const said = [];
  const plan = await ai.plan({ request: 'x', problemSets: true, offline: true }, (t) => said.push(t));
  const goal = plan.children[0].children[0];
  assert.equal(plan.offline, true);
  const sets = requests.filter((r) => r.op === 'goals.problems');
  assert.equal(sets.length, 2);
  assert.deepEqual(sets[0].args.types, ['choice', 'numeric']);
  assert.deepEqual(sets[1].args.avoid, ['Pick b', 'Half of one']);
  assert.deepEqual(goal.set.problems.map((q) => q.type), ['choice', 'numeric']);
  assert.equal(goal.hasSpare, true);
  assert.equal(goal.spare, undefined);                                  // the page never sees it
  assert.match(said.at(-1), /1 of 1/);
  const { attempt } = await ai.submit(plan.id, goal.id, { q1: '0', q2: '0' });
  assert.equal(attempt.pass, false);
  // No AI now: the retake is the spare.
  const offline = goalsAi({ store, vault: {}, engine: { request: async () => { throw new Error('offline'); } } });
  const retaken = await offline.problems(plan.id, goal.id, {});
  const node = retaken.children[0].children[0];
  assert.equal(node.hasSpare, false);
  assert.equal(node.set.problems.length, 2);
  await assert.rejects(offline.problems(plan.id, goal.id, {}).then(() => offline.submit(plan.id, goal.id, {})).then(() => offline.problems(plan.id, goal.id, {})), /offline/);
});

test('without a model or a key, the planner says so', async () => {
  const store = new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grade-')));
  const none = goalsAi({ store, vault: {}, engine: { settings: async () => ({ settings: {} }) } });
  assert.equal((await none.available()).ok, false);
  const local = goalsAi({ store, vault: {}, engine: { settings: async () => ({ settings: { model: 'llama', base_url: 'http://localhost:11434/v1' } }) } });
  assert.equal((await local.available()).ok, true);
  const keyless = goalsAi({ store, vault: {}, engine: {
    settings: async () => ({ settings: { model: 'm', key_env: 'K' } }), credentials: async () => ({ credentials: { K: false } }) } });
  assert.match((await keyless.available()).reason, /needs a key/);
});
