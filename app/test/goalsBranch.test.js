'use strict';
/* Revising one branch of a plan with AI: only that branch is written. Every other branch, every id
   and every canvas position is kept — including an edit made while the engine was thinking, while a
   change to the branch being rewritten itself is refused — and a goal the model keeps keeps its id,
   its completion, its notes, its attachments and its problem set and attempts. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GoalStore } = require('../src/main/goals/store.js');
const { branchPlanning } = require('../src/main/goals/branchPlanning.js');

const pad = (n) => String(n).padStart(2, '0');
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (d, days) => { const at = new Date(d); at.setDate(at.getDate() + days); return day(at); };

async function setup(reply, make) {
  const store = new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-branch-')));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const plan = await store.save({ mode: 'ai', title: 'Move', request: 'I want to move house',
    canvas: { positions: { bbbb: { x: 10, y: 20 }, cccc: { x: 30, y: 40 }, k111: { x: 5, y: 6 } } },
    children: [
      { id: 'bbbb', title: 'Packing', children: [{ id: 'k111', title: 'Boxes', due: day(today) }] },
      { id: 'cccc', title: 'Moving day' },
    ] });
  await store.saveMaterial(plan.id, [{ name: 'notes', text: 'the plan text' }]);
  const calls = [];
  const engine = make ? make(calls) : { request: async (op, params) => { calls.push({ op, params }); return { plan: reply }; } };
  return { store, calls, plan, today, branch: branchPlanning({ engine, store }) };
}

/** An engine whose reply waits: `asked` resolves once the request is in flight, `answer` sends it. */
function lateEngine(reply, calls) {
  let answer;
  let asked;
  const ready = new Promise((r) => { asked = r; });
  return { ready, answer: (p) => answer(p || { plan: reply }),
    request: (op, params) => { calls.push({ op, params }); asked(); return new Promise((r) => { answer = r; }); } };
}

test('expand writes only the named branch, in the engine’s shape, and keeps everything else', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'aaaa', title: 'Order boxes', kind: 'task', offset_days: 3, children: [] }] },
  ] };
  const { branch, calls, store, plan, today } = await setup(reply);
  const fresh = await branch.expand(plan.id, 'bbbb');
  assert.equal(calls[0].op, 'goals.expand');
  assert.equal(calls[0].params.node, 'bbbb');
  assert.deepEqual(calls[0].params.sources, [{ name: 'notes', text: 'the plan text' }]);
  assert.equal(calls[0].params.today, day(today));
  assert.equal(calls[0].params.horizon_days, 90);
  const sent = calls[0].params.plan;
  assert.deepEqual(sent.branches.map((b) => b.id), ['bbbb', 'cccc']);
  assert.equal(sent.branches[0].goals[0].offset_days, 0);
  assert.equal(sent.branches[0].goals[0].due, undefined);
  const raw = await store.raw(plan.id);
  assert.equal(raw.children[0].children[0].id, 'aaaa');
  assert.equal(raw.children[0].children[0].due, plus(today, 3));
  assert.equal(raw.children[1].id, 'cccc');
  assert.deepEqual(raw.canvas.positions.cccc, { x: 30, y: 40 });
  assert.equal(fresh.id, plan.id);
});

test('a goal the model keeps keeps its id, so its set and attempts survive the rewrite', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'zzzz', title: 'Boxes', kind: 'task', offset_days: 1, children: [] }] },
  ] };
  const { branch, store, plan } = await setup(reply);
  await store.update(plan.id, (p) => { p.children[0].children[0].attempts = [{ id: 'a1', pass: true }]; });
  await branch.expand(plan.id, 'bbbb');
  const goal = (await store.raw(plan.id)).children[0].children[0];
  assert.equal(goal.id, 'k111');
  assert.deepEqual(goal.attempts, [{ id: 'a1', pass: true }]);
});

test('repair sends the problem and rewrites the branch', async () => {
  const reply = { revision: 1, branches: [
    { id: 'cccc', title: 'Moving day', goals: [{ id: 'dddd', title: 'Hire a van', kind: 'task', offset_days: 2, children: [] }] },
  ] };
  const { branch, calls, store, plan, today } = await setup(reply);
  await branch.repair(plan.id, 'cccc', 'the dates are wrong');
  assert.equal(calls[0].op, 'goals.repair');
  assert.equal(calls[0].params.node, 'cccc');
  assert.equal(calls[0].params.problem, 'the dates are wrong');
  const raw = await store.raw(plan.id);
  assert.equal(raw.children[1].children[0].title, 'Hire a van');
  assert.equal(raw.children[1].children[0].due, plus(today, 2));
  assert.equal(raw.children[0].id, 'bbbb');
});

test('a branch or a plan that cannot be revised is refused, before the engine is asked', async () => {
  const { branch, calls, store, plan } = await setup({ revision: 1, branches: [] });
  await assert.rejects(() => branch.expand(plan.id, 'zzzz'), /no longer exists/);
  const manual = await store.save({ mode: 'manual', title: 'Plain', children: [{ id: 'dddd', title: 'Step' }] });
  await assert.rejects(() => branch.expand(manual.id, 'dddd'), /written with AI/);
  await assert.rejects(() => branch.expand(plan.id, 'bbbb'), /did not write that branch/);
  assert.equal(calls.length, 1);
});

test('a goal the model keeps keeps everything the person put on it', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'zzzz', title: 'Boxes', kind: 'task', offset_days: 4, children: [] }] },
  ] };
  const { branch, store, plan, today } = await setup(reply);
  await store.update(plan.id, (p) => {
    const goal = p.children[0].children[0];
    goal.status = 'done';
    goal.completedAt = Date.now();
    goal.note = 'tape the bottom first';
    goal.ordered = true;
    goal.collapsed = true;
    goal.materials = [{ vault: '/fixture', path: 'notes/boxes.md', name: 'boxes.md' }];
  });
  await branch.expand(plan.id, 'bbbb');
  const goal = (await store.raw(plan.id)).children[0].children[0];
  assert.equal(goal.id, 'k111');
  assert.equal(goal.status, 'done');
  assert.equal(goal.note, 'tape the bottom first');
  assert.equal(goal.ordered, true);
  assert.equal(goal.collapsed, true);
  assert.equal(Number.isFinite(goal.completedAt), true);
  assert.deepEqual(goal.materials.map((m) => m.path), ['notes/boxes.md']);
  assert.equal(goal.due, plus(today, 4)); // what the operation owns is still written
});

test('an id the reply names wins over a title, so a renamed goal is the same goal', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'k111', title: 'Boxes and tape', kind: 'task', offset_days: 0, children: [] }] },
  ] };
  const { branch, store, plan } = await setup(reply);
  await store.update(plan.id, (p) => { p.children[0].children[0].status = 'done'; });
  await branch.expand(plan.id, 'bbbb');
  const goal = (await store.raw(plan.id)).children[0].children[0];
  assert.equal(goal.id, 'k111');
  assert.equal(goal.title, 'Boxes and tape');
  assert.equal(goal.status, 'done');
});

test('two goals with the same title keep their own ids', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [
      { id: 'old1', title: 'Practice', kind: 'task', offset_days: 0, children: [] },
      { id: 'old2', title: 'Practice', kind: 'task', offset_days: 1, children: [] },
    ] },
  ] };
  const { branch, store, plan } = await setup(reply);
  const seeded = structuredClone(await store.raw(plan.id));
  seeded.children[0].children = [{ id: 'old1', title: 'Practice' }, { id: 'old2', title: 'Practice' }];
  await store.save(seeded);
  await branch.expand(plan.id, 'bbbb');
  assert.deepEqual((await store.raw(plan.id)).children[0].children.map((g) => g.id), ['old1', 'old2']);
});

test('a title that names two stored goals decides nothing, so no goal is merged onto another', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [
      { id: 'aaaa', title: 'Practice', kind: 'task', offset_days: 0, children: [] },
      { id: 'gggg', title: 'Practice', kind: 'task', offset_days: 1, children: [] },
    ] },
  ] };
  const { branch, store, plan } = await setup(reply);
  const seeded = structuredClone(await store.raw(plan.id));
  seeded.children[0].children = [{ id: 'old1', title: 'Practice' }, { id: 'old2', title: 'Practice' }];
  await store.save(seeded);
  await branch.expand(plan.id, 'bbbb');
  assert.deepEqual((await store.raw(plan.id)).children[0].children.map((g) => g.id), ['aaaa', 'gggg']);
});

test('an id the reply names anywhere in it is reserved before any title is matched', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [
      { id: 'new1', title: 'Boxes', kind: 'task', offset_days: 0, children: [] },
      { id: 'k111', title: 'Boxes and tape', kind: 'task', offset_days: 1, children: [] },
    ] },
  ] };
  const { branch, store, plan } = await setup(reply);
  await store.update(plan.id, (p) => {
    const goal = p.children[0].children[0];
    goal.status = 'done';
    goal.note = 'mine';
  });
  await branch.expand(plan.id, 'bbbb');
  const goals = (await store.raw(plan.id)).children[0].children;
  assert.deepEqual(goals.map((g) => g.id), ['new1', 'k111']);
  assert.equal(goals[0].status, 'open'); // the earlier goal did not take k111's completion…
  assert.equal(goals[0].note, '');
  assert.equal(goals[1].status, 'done'); // …which is still on the goal the reply named
  assert.equal(goals[1].note, 'mine');
});

test('two revisions of the same branch do not both save', async () => {
  const calls = [];
  const replies = [];
  const engine = { request: (op, params) => { calls.push({ op, params }); return new Promise((r) => replies.push(r)); } };
  const { store, plan, branch } = await setup(null, () => engine);
  const pending = [branch.expand(plan.id, 'bbbb'), branch.expand(plan.id, 'bbbb')];
  while (replies.length < 2) await new Promise((r) => setTimeout(r, 0));
  replies.forEach((answer, i) => answer({ plan: { branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'k111', title: `Reply ${i}`, kind: 'task', offset_days: 0, children: [] }] },
  ] } }));
  const settled = await Promise.allSettled(pending);
  // Exactly one revision may save. Which of two concurrent calls reaches the queue first is a
  // property of the store under load, and the reply a call is answered with is paired by *request*
  // order rather than by this array's, so the claim is the count, the refusal and the winner's write.
  assert.deepEqual([...settled.map((s) => s.status)].sort(), ['fulfilled', 'rejected']);
  const lost = settled.findIndex((s) => s.status === 'rejected');
  assert.match(settled[lost].reason.message, /changed while the engine was writing it/);
  const saved = (await store.raw(plan.id)).children[0].children[0].title;
  assert.ok(saved === 'Reply 0' || saved === 'Reply 1', `one reply saved, and it is one of the two: ${saved}`);
});

test('an edit made while the engine is thinking is still there when the reply lands', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'k111', title: 'Boxes', kind: 'task', offset_days: 0, children: [] }] },
  ] };
  const calls = [];
  const engine = lateEngine(reply, calls);
  const { store, plan, branch } = await setup(reply, () => engine);
  const pending = branch.expand(plan.id, 'bbbb');
  await engine.ready;
  const edit = structuredClone(await store.raw(plan.id));
  edit.children[1].title = 'Moving day (later)';
  edit.canvas.positions.cccc = { x: 77, y: 88 };
  await store.save(edit);
  engine.answer();
  const fresh = await pending;
  const raw = await store.raw(plan.id);
  assert.equal(raw.children[1].title, 'Moving day (later)');
  assert.equal(raw.children[1].id, 'cccc');
  assert.deepEqual(raw.canvas.positions.cccc, { x: 77, y: 88 });
  assert.equal(raw.children[0].children[0].title, 'Boxes');
  assert.equal(fresh.id, plan.id);
});

test('a change to the branch being written is refused rather than overwritten', async () => {
  const reply = { revision: 1, branches: [
    { id: 'bbbb', title: 'Packing', goals: [{ id: 'k111', title: 'Boxes', kind: 'task', offset_days: 0, children: [] }] },
  ] };
  const calls = [];
  const engine = lateEngine(reply, calls);
  const { store, plan, branch } = await setup(reply, () => engine);
  const pending = branch.expand(plan.id, 'bbbb');
  await engine.ready;
  const edit = structuredClone(await store.raw(plan.id));
  edit.children[0].children[0].title = 'Big boxes';
  await store.save(edit);
  engine.answer();
  await assert.rejects(() => pending, /changed while the engine was writing it/);
  const raw = await store.raw(plan.id);
  assert.equal(raw.children[0].children[0].title, 'Big boxes'); // the person’s change stands
  assert.equal(raw.children[0].children.length, 1); // and the reply was not written
});

test('a page save queued during a store revision starts from the published revision', async () => {
  const { store, plan } = await setup(null);
  let pageSave;
  await store.revise(plan.id, (latest) => {
    queueMicrotask(() => {
      const page = structuredClone(store.plans.get(plan.id));
      page.children[0].children[0].note = 'page edit';
      pageSave = store.save(page);
    });
    latest.children[0].children[0].title = 'AI boxes';
    return latest;
  });
  await pageSave;
  const saved = (await store.raw(plan.id)).children[0].children[0];
  assert.equal(saved.title, 'AI boxes');
  assert.equal(saved.note, 'page edit');
  const reopened = new GoalStore(path.dirname(store.dir));
  assert.deepEqual((await reopened.raw(plan.id)).children[0].children[0], saved);
});


test('a page save already in flight cannot overwrite a later revision', async () => {
  const { store, plan } = await setup(null);
  const page = structuredClone(plan);
  page.summary = 'page edit';
  await Promise.all([
    store.save(page),
    store.revise(plan.id, (latest) => {
      latest.children[0].children[0].title = 'AI boxes';
      return latest;
    }),
  ]);
  const saved = await new GoalStore(path.dirname(store.dir)).raw(plan.id);
  assert.equal(saved.summary, 'page edit');
  assert.equal(saved.children[0].children[0].title, 'AI boxes');
});
