'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { TaskStore } = require('../src/main/tasks');
const child = id => ({ type: 'child.begin', child_id: id, binding: id, kind: 'worker', objective: 'Read text', capabilities: ['private_draft'], budget: {} });
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-task-children-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const store = new TaskStore(path.join(base, 'private'));
  await store.journal(root, 'parent', { type: 'begin', assignment: 'root', objective: 'Research', budget: { max_requests: 1 } });
  return { store, root };
}

test('concurrent siblings share atomic parent admission and cancellation retains late receipts', async t => {
  const { store, root } = await fixture(t);
  await store.journal(root, 'parent', child('one')); await store.journal(root, 'parent', child('two'));
  const answers = await Promise.all(['one', 'two'].map(id => store.journal(root, 'parent', { type: 'child.request', child_id: id, request_id: id })));
  assert.equal(answers.filter(r => r.ok).length, 1); assert.equal(answers.filter(r => r.refused === 'budget_exhausted').length, 1);
  const before = await store.read(root, 'parent'); assert.equal(before.usage.in_flight, 1); assert.equal(before.usage.cost_complete, false);
  await store.cancel(root, 'parent');
  await store.journal(root, 'parent', { type: 'child.receipt', child_id: 'one', request_id: 'one', usage: { input_tokens: 11, output_tokens: 5, usd: .1 } });
  const refused = await store.journal(root, 'parent', { type: 'child.state', child_id: 'one', state: 'completed', result: { output: 'late' } });
  assert.equal(refused.refused, 'cancelled');
  const after = await store.read(root, 'parent'); assert.equal(after.usage.input_tokens, 11); assert.equal(after.usage.cost_complete, true);
  assert.equal(after.children.one.state, 'cancelled'); assert.equal(after.children.one.result, undefined);
});

test('failed disk replacement does not expose an unsaved completed result', async t => {
  const { store, root } = await fixture(t); await store.journal(root, 'parent', child('one'));
  const file = store.file(root), backup = file + '.saved';
  await fs.rename(file, backup); await fs.mkdir(file);
  await assert.rejects(() => store.journal(root, 'parent', { type: 'child.state', child_id: 'one', state: 'completed', result: { output: 'unsaved' } }));
  assert.equal((await store.read(root, 'parent')).children.one.result, undefined);
  await fs.rmdir(file); await fs.rename(backup, file);
  assert.equal((await new TaskStore(store.base).read(root, 'parent')).children.one.result, undefined);
});
