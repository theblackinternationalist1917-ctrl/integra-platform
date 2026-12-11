'use strict';
/* Reading a plan's goals against the material it was written from. Main asks the engine's
   `goals.source_check` with the plan in the engine's own shape (branches/goals/offset_days) and the
   stored material, and hands the report back to the page — or null, without asking at all, when there
   is no material to read against or the reply carries no report. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GoalStore } = require('../src/main/goals/store.js');
const { branchPlanning } = require('../src/main/goals/branchPlanning.js');

const REPORT = {
  judge: 'local-entailment', sources: 1, goals: 1, checked: 1, status: 'unresolved', bound: 16,
  unsupported: [{ id: 'k111', title: 'Boxes', reason: 'the sources do not support this: buy tape' }],
  note: '1 of 1 goals read were not grounded in the sources — a question to answer, not a rejection.',
};

async function setup(reply) {
  const store = new GoalStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-source-')));
  const plan = await store.save({ mode: 'ai', title: 'Move', request: 'I want to move house', children: [
    { id: 'bbbb', title: 'Packing', children: [{ id: 'k111', title: 'Boxes', detail: 'Buy tape' }] },
  ] });
  const calls = [];
  const engine = { request: async (op, params) => { calls.push({ op, params }); return reply; } };
  return { store, calls, plan, branch: branchPlanning({ engine, store }) };
}

test('the check asks the engine for the report, in the engine’s own shape, over the stored material', async () => {
  const { branch, calls, plan, store } = await setup({ grounding: REPORT });
  await store.saveMaterial(plan.id, [{ name: 'notes', text: 'the material' }]);
  const report = await branch.sourceCheck(plan.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'goals.source_check');
  assert.deepEqual(calls[0].params.sources, [{ name: 'notes', text: 'the material' }]);
  assert.equal(calls[0].params.plan.branches[0].id, 'bbbb');
  assert.deepEqual(calls[0].params.plan.branches[0].goals.map((g) => g.id), ['k111']);
  assert.equal(calls[0].params.plan.branches[0].goals[0].detail, 'Buy tape');
  assert.deepEqual(report, REPORT);
});

test('a plan with no material is not checked and owes no notice', async () => {
  const { branch, calls, plan } = await setup({ grounding: REPORT });
  assert.equal(await branch.sourceCheck(plan.id), null);
  assert.equal(calls.length, 0);
});

test('a reply carrying no report is null, not a missing key the page would read as a pass', async () => {
  const { branch, plan, store } = await setup({ revision: 1 });
  await store.saveMaterial(plan.id, [{ name: 'notes', text: 'the material' }]);
  assert.equal(await branch.sourceCheck(plan.id), null);
});
