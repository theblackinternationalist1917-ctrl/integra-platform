'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { WorkflowStore } = require('../src/main/workflows');
const { registerWorkflows } = require('../src/main/workflowIpc');

test('private workflows survive restart, scope to a vault, and serialize revisions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-workflows-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const a = path.join(dir, 'a'), b = path.join(dir, 'b'); await fs.mkdir(a); await fs.mkdir(b);
  const store = new WorkflowStore(path.join(dir, 'private'));
  const args = { workflow_id: 'research', expected_revision: 0,
    state: { schema: 1, id: 'research', state: 'running', objective: 'Read sources', orders: [{ state: 'completed' }] } };
  const writes = await Promise.allSettled([store.handle(a, 'workflow.write', args), store.handle(a, 'workflow.write', args)]);
  assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
  const reopened = new WorkflowStore(path.join(dir, 'private'));
  assert.equal((await reopened.handle(a, 'workflow.read', args)).state.revision, 1);
  assert.equal((await reopened.handle(b, 'workflow.read', args)).state, null);
  assert.equal((await reopened.list(a))[0].state, 'interrupted');
  assert.deepEqual(await fs.readdir(a), []);
  let guards = 0;
  await assert.rejects(reopened.handle(a, 'workflow.write', { ...args, expected_revision: 1 }, () => {
    if (++guards === 4) throw new Error('Session expired');
  }), /expired/);
  assert.equal((await reopened.handle(a, 'workflow.read', args)).state.revision, 1);
  const file = path.join(await reopened.directory(a), 'research.json');
  await fs.writeFile(file, '{broken');
  await assert.rejects(reopened.handle(a, 'workflow.write', args));
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
});

test('switching vaults during creation or dispatch never retains work in the new vault', async () => {
  for (const boundary of ['workflow.create', 'workflow.run']) {
    const handlers = new Map(), vault = { isOpen: true, root: '/A', generation: 1 }, calls = [];
    const controls = registerWorkflows({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, store: {}, busy: () => false,
      changed() {}, request: async op => { calls.push(op); if (op === boundary) { vault.root = '/B'; vault.generation++; } } });
    await assert.rejects(handlers.get('assistant:startWorkflow')(null, {}), /Vault changed/);
    assert.deepEqual(calls, boundary === 'workflow.create' ? ['workflow.create'] : ['workflow.create', 'workflow.run']);
    assert.equal(controls.busy(), false);
  }
});

test('a workflow completing before its run acknowledgement does not leave the UI busy', async () => {
  const handlers = new Map(), vault = { isOpen: true, root: '/A', generation: 1 };
  let controls; const requests = [];
  controls = registerWorkflows({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, store: {}, busy: () => false,
    changed() {}, request: async (op, args) => {
      requests.push({ op, id: args.workflow_id });
      if (op === 'workflow.run') {
        assert.equal(controls.busy(), true);
        controls.event({ type: 'workflow_progress', workflow_id: args.workflow_id, state: 'completed' });
      }
    } });
  await handlers.get('assistant:startWorkflow')(null, {});
  assert.equal(controls.busy(), false);
  assert.deepEqual(requests.map(r => r.op), ['workflow.create', 'workflow.run']);
  assert.equal(typeof requests[0].id, 'string');
  assert.equal(requests[1].id, requests[0].id);
});

test('pending creation reserves the host before another start or resume can dispatch', async () => {
  const handlers = new Map(), calls = []; let release;
  const gate = new Promise(resolve => { release = resolve; });
  const controls = registerWorkflows({ ipcMain: { handle: (n, fn) => handlers.set(n, fn) },
    vault: { isOpen: true, root: '/A', generation: 1 }, store: {}, busy: () => false, changed() {},
    request: async (op, args) => { calls.push({ op, id: args.workflow_id }); if (op === 'workflow.create') await gate; } });
  const first = handlers.get('assistant:startWorkflow')(null, {});
  assert.equal(controls.busy(), true);
  await assert.rejects(handlers.get('assistant:startWorkflow')(null, {}), /current work/);
  await assert.rejects(handlers.get('assistant:runWorkflow')(null, 'other'), /current work/);
  release(); const id = await first;
  assert.deepEqual(calls, [{ op: 'workflow.create', id }, { op: 'workflow.run', id }]);
  assert.equal(controls.busy(), true);
  controls.event({ type: 'workflow_progress', workflow_id: id, state: 'completed' });
  assert.equal(controls.busy(), false);
});

test('connection resets during resume preserve pending and acknowledged workflow reservations', async () => {
  for (const reset of [c => c.reset(), c => c.event({ type: 'reset' }), c => c.event({ type: 'unavailable' })]) {
    const handlers = new Map(); let release, controls;
    const gate = new Promise(resolve => { release = resolve; });
    controls = registerWorkflows({ ipcMain: { handle: (n, fn) => handlers.set(n, fn) },
      vault: { isOpen: true, root: '/A', generation: 1 }, store: {}, busy: () => false, changed() {},
      request: async () => { reset(controls); await gate; } });
    const resumed = handlers.get('assistant:runWorkflow')(null, 'research');
    assert.equal(controls.busy(), true);
    await assert.rejects(handlers.get('assistant:startWorkflow')(null, {}), /current work/);
    release(); await resumed;
    assert.equal(controls.busy(), true);
    controls.event({ type: 'workflow_progress', workflow_id: 'research', state: 'completed' });
    assert.equal(controls.busy(), false);
  }
});
