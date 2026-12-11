'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WorkflowHost, registerWorkflows } = require('../src/main/workflows/host');
const { setup, apply, person, until, fixture, operationId } = require('./workflowSupport');
const { validate } = require('../src/main/workflows/legacyFence');
const Y = require('yjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
function options(a, r) {
  return { vault: { isOpen: true, root: a.root, generation: 1 }, dataDir: r.base,
    protection: { encrypt: async () => { throw new Error('Unexpected local secret access'); } },
    collab: { ready: Promise.resolve(), service: { forRoot: async () => a.id, live: () => a,
      open: new Map([[a.id, { shared: a }]]) } } };
}
test('host binds the actor, isolates assistant capabilities and rejects old whole-plan writes after activation', async t => {
  const { a, r, members: [, b], id } = await setup(t, 1);
  const handlers = new Map(), hostCalls = {}, originalWrites = [];
  const goals = { save: async p => { originalWrites.push(p); }, write: async () => {}, list: async () => [], raw: async () => ({}) };
  const host = registerWorkflows({ ...options(b, r), goals, hostCalls, ipcMain: { handle: (name, fn) => handlers.set(name, fn) } });
  const caps = await hostCalls['workflows.capabilities']();
  assert.equal(caps.version, 1); assert.equal(caps.activationReady, false);
  assert.deepEqual(Object.keys(hostCalls).sort(), ['workflows.capabilities', 'workflows.inspect']);
  const future = {};
  registerWorkflows({ ...options(b, r), consumers: () => ['goals-v1', 'curricula-v1', 'overview-v1'],
    hostCalls: future, ipcMain: { handle: () => {} } });
  await assert.rejects(() => future['workflows.apply']({ operationId: operationId(), action: 'edit', workflow: id,
    expectedRevision: b.workflows.head(id).record.plan.revision, patch: { title: 'Unauthorized' } }, () => {}), /administrators/);
  assert.equal((await handlers.get('workflows:inspect')({}, { workflow: id })).plan.title, fixture.plan.title);
  await a.workflows.upgrade('legacy_host_test', [{ kind: 'plan', id: 'legacyplan', hash: 'a'.repeat(64) }],
    { directCreator: true, consumers: ['goals-v1', 'curricula-v1', 'overview-v1'] });
  const adminHost = new WorkflowHost({ ...options(a, r), goals });
  const conflict = await adminHost.call('apply', { operationId: operationId(), action: 'edit', workflow: id, expectedRevision: 99, patch: { title: 'Stale' } });
  assert.equal(conflict.conflict, true); assert.equal(conflict.code, 'WORKFLOW_CONFLICT');
  await assert.rejects(() => goals.save({ id: 'legacyplan', children: [], doneBy: 'forged' }), /workflow API/);
  await goals.save({ id: 'unupgraded', children: [] }); assert.equal(originalWrites.length, 1);
});
test('a vault switch during host lookup cannot redirect workflow mutations', async t => {
  const { a, r, id } = await setup(t, 0), o = options(a, r);
  let release; o.collab.service.forRoot = () => new Promise(resolve => { release = resolve; });
  const host = new WorkflowHost(o), pending = host.call('apply', { operationId: operationId(), action: 'edit', workflow: id,
    expectedRevision: 0, patch: { title: 'Stale' } });
  await until(() => release); o.vault.generation++; release(a.id);
  await assert.rejects(() => pending, /Vault changed/);
  assert.equal(a.workflows.head(id).record.plan.title, fixture.plan.title);
});
test('an upgraded plan cannot be changed through the legacy shared index', () => {
  const before = new Y.Doc(), after = new Y.Doc();
  before.getMap('plans').set('p:legacyplan', { title: 'Original' });
  Y.applyUpdate(after, Y.encodeStateAsUpdate(before)); after.getMap('plans').set('p:legacyplan', { title: 'Bypass' });
  const shared = { workflows: { checkpoint: { sources: [{ kind: 'plan', id: 'legacyplan' }] } } };
  assert.throws(() => validate(shared, before, after), /workflow API/);
  assert.doesNotThrow(() => validate({}, before, after)); before.destroy(); after.destroy();
});

test('personal workflow identity and private progress survive a vault rename and host restart', async t => {
  const { a, r } = await setup(t, 0), root = path.join(r.base, 'personal'); await fs.mkdir(root);
  const o = options(a, r); o.vault.root = root; o.collab.service.forRoot = async () => null;
  const key = crypto.randomBytes(32);
  o.protection = {
    encrypt: async text => {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    decrypt: async text => {
      const bytes = Buffer.from(text, 'base64'), cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
    },
  };
  const first = new WorkflowHost(o), w = await first.current();
  const plan = structuredClone(fixture.plan); plan.vault = w.shared.id;
  await apply(w, 'create', { plan }); await w.saveLearning(plan.id, { score: 9 });
  const moved = path.join(r.base, 'personal-renamed'); await fs.rename(root, moved); o.vault.root = moved; o.vault.generation++;
  assert.equal((await first.current()).shared.id, w.shared.id);
  await first.close();
  const second = new WorkflowHost(o); t.after(() => second.close());
  const view = await second.call('inspect', { workflow: plan.id });
  assert.equal(view.plan.vault, w.shared.id); assert.equal(view.private.learning.score, 9);
});
