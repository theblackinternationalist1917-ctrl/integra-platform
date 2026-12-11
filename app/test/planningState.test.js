'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { PlanningStore } = require('../src/main/planningState');
const { GoalStore } = require('../src/main/goals/store');
const { checkpointPlanning } = require('../src/main/goals/checkpointPlanning');
const { goalsAi } = require('../src/main/goals/ai');
const input = { request: 'Move home', sources: [], today: '2026-10-16', horizon_days: 30, problem_sets: false };
const made = { title: 'Move', summary: 'Prepare', branches: [{ id: 'bbbb', title: 'Packing', summary: 'Get ready', goals: [{ id: 'gggg', title: 'Collect cartons', detail: 'Enough', kind: 'task', offset_days: 3, sources: [], children: [] }] }] };
const state = id => ({ schema: 1, id, revision: 0, inputs: input, pipeline: { outline: { branches: [{}] }, done: [], next_branch: 0 }, status: 'running', error: null, result: null });
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-planning-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const jobs = new PlanningStore(dir), store = new GoalStore(dir), calls = [];
  const engine = { generation: 0, planning: jobs, async request(op, args) {
    calls.push({ op, args });
    if (op === 'goals.checkpoint') return { checkpoint: null };
    const record = await jobs.read(args.checkpoint_id);
    const saved = state(args.checkpoint_id); saved.inputs = record.state?.inputs || record.meta.input;
    saved.status = 'completed'; saved.result = { plan: made, coverage: { goals: 1, branches: 1, missing_milestone_weeks: [2] } };
    await jobs.handle('planning.write', { checkpoint_id: args.checkpoint_id, expected_revision: record.state?.revision || 0, state: saved });
    return saved.result;
  } };
  const vault = { isOpen: false }, ai = { material: async () => [], writeAhead: async () => {} };
  return { dir, jobs, store, engine, ai, vault, calls, controller: checkpointPlanning({ engine, store, ai, vault }) };
}

test('planning state survives reopening, compare-and-swap serializes writers and fences before rename', async t => {
  const { dir, jobs } = await setup(t), id = await jobs.begin(input, {}), original = state(id);
  const args = { checkpoint_id: id, expected_revision: 0, state: original };
  const settled = await Promise.allSettled([jobs.handle('planning.write', args), jobs.handle('planning.write', args)]);
  assert.deepEqual(settled.map(r => r.status), ['fulfilled', 'rejected']);
  const reopened = new PlanningStore(dir), saved = (await reopened.handle('planning.read', { checkpoint_id: id })).state;
  assert.equal(saved.revision, 1);
  let guards = 0;
  await assert.rejects(reopened.handle('planning.write', { ...args, expected_revision: 1 }, () => { if (++guards === 3) throw new Error('Session expired'); }), /Session expired/);
  assert.equal((await reopened.read(id)).state.revision, 1);
  assert(!(await fs.readdir(jobs.dir)).some(n => n.endsWith('.tmp')));
});

test('corrupt drafts and unsafe ids are refused without overwriting the saved file', async t => {
  const { jobs } = await setup(t), id = await jobs.begin(input, {});
  await fs.writeFile(jobs.file(id), '{damaged');
  await assert.rejects(jobs.read(id)); assert.equal(await fs.readFile(jobs.file(id), 'utf8'), '{damaged');
  assert.throws(() => jobs.file('../escape'), /Invalid/);
});

test('interrupted engine state resumes saved inputs after reconnect and uses the original calendar', async t => {
  const h = await setup(t), id = await h.jobs.begin(input, {});
  const saved = state(id); saved.pipeline.done = [{ id: 'bbbb' }]; saved.status = 'running';
  await h.jobs.handle('planning.write', { checkpoint_id: id, expected_revision: 0, state: saved });
  assert.equal((await h.jobs.list())[0].status, 'interrupted');
  const actual = h.engine.request;
  h.engine.request = async (op, args) => { if (op === 'goals.checkpoint') h.engine.generation++; return actual(op, args); };
  const result = await h.controller.resume(id);
  assert.equal(h.calls[1].op, 'goals.resume'); assert.deepEqual(h.calls[1].args, { checkpoint_id: id });
  assert.equal(result.plan.children[0].children[0].due, '2026-10-19');
  assert.deepEqual(result.coverage.missing_milestone_weeks, [2]);
});

test('a lost installation receipt reuses the same plan and preserves later edits across app restart', async t => {
  const h = await setup(t), receipt = h.jobs.receipt.bind(h.jobs);
  h.jobs.receipt = async () => { throw new Error('app died after plan write'); };
  await assert.rejects(h.controller.start({ request: input.request }), /app died/);
  const [draft] = await h.jobs.list(), [plan] = await h.store.list();
  plan.title = 'My edited plan'; plan.children[0].children[0].note = 'Keep this'; await h.store.save(plan);
  const jobs = new PlanningStore(h.dir), store = new GoalStore(h.dir);
  h.engine.planning = jobs;
  const next = checkpointPlanning({ ...h, store, jobs });
  const recovered = await next.resume(draft.id);
  assert.equal((await store.list()).length, 1); assert.equal(recovered.plan.id, plan.id);
  assert.equal(recovered.plan.title, 'My edited plan'); assert.equal(recovered.plan.children[0].children[0].note, 'Keep this');
  assert.equal(recovered.plan.planningCheckpoint, undefined);
  assert.equal((await jobs.list())[0].status, 'saved');
  await receipt(draft.id, plan.id);
});

test('a replaced engine session cannot install late generated output', async t => {
  const h = await setup(t), actual = h.engine.request;
  h.engine.request = async (op, args) => { const result = await actual(op, args); if (op === 'goals.staged') h.engine.generation++; return result; };
  await assert.rejects(h.controller.start({ request: input.request }), /session changed/);
  assert.equal((await h.store.list()).length, 0);
  assert.equal((await h.jobs.list())[0].status, 'ready');
});

test('installed drafts open the existing plan without inference; deleting that plan never recreates it', async t => {
  const h = await setup(t), first = await h.controller.start({ request: input.request });
  const [draft] = await h.jobs.list(), count = h.calls.length;
  assert.equal((await h.controller.resume(draft.id)).plan.id, first.plan.id); assert.equal(h.calls.length, count);
  await h.store.remove(first.plan.id);
  await assert.rejects(h.controller.resume(draft.id), /deleted/); assert.equal((await h.store.list()).length, 0);
});

test('offline preparation retains completed sets and attempts and only fills a missing spare', async t => {
  const h = await setup(t), plan = await h.store.save({ title: 'Study', children: [{ id: 'quiz', kind: 'problems', title: 'Practise' }] });
  await h.store.update(plan.id, p => { const n = p.children[0]; n.set = { id: 'first', problems: [{ id: 'q1', type: 'numeric', prompt: 'Two plus two?', answer: 4, tolerance: 0 }] }; n.attempts = [{ id: 'attempt' }]; });
  let calls = 0;
  const ai = goalsAi({ store: h.store, vault: h.vault, engine: { request: async () => { calls++; return { problems: [{ id: 'q2', type: 'numeric', prompt: 'Three plus three?', answer: 6, tolerance: 0 }] }; } } });
  await ai.writeAhead(plan.id, () => {}); await ai.writeAhead(plan.id, () => {});
  const goal = (await h.store.raw(plan.id)).children[0];
  assert.equal(calls, 1); assert.equal(goal.set.id, 'first'); assert.deepEqual(goal.attempts, [{ id: 'attempt' }]); assert(goal.spare);
});

test('a vault switched while the draft was being created is never dispatched under the new vault', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-planning-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = { isOpen: true, root: path.join(dir, 'A'), generation: 1 }, calls = [];
  // The durable create awaits: the person switches vaults inside that await.
  const jobs = { begin: async () => { vault.root = path.join(dir, 'B'); vault.generation += 1; return 'draft-1234'; } };
  const engine = { generation: 0, request: async op => { calls.push(op); return { checkpoint: null }; } };
  const ai = { material: async () => [{ name: 'A', text: 'private A' }] };
  await assert.rejects(checkpointPlanning({ engine, jobs, vault, ai, store: {} }).start({ request: 'Use A' }), /Vault changed/);
  assert.deepEqual(calls, []);
});
