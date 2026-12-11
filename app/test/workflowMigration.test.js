'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { room, connect, until } = require('./collabRoom');
const { WorkflowMigration, CONSUMERS } = require('../src/main/workflows/migration');
const { WorkflowRuntime } = require('../src/main/workflows/runtime');
const { open, hash } = require('../src/main/workflows/crypto');
const { apply } = require('./workflowSupport');
const source = () => [{ kind: 'plan', content: { id: 'legacyplan', title: 'Research', summary: 'Our purpose', created: 42, updated: 53,
  children: [{ id: 'legacytask', title: 'Practice', detail: 'Read carefully', kind: 'problems', status: 'done', completedAt: 52,
    set: { questions: [{ id: 'q1', kind: 'unsupported_essay', rubric: 'argument', key: 'preserve this' }] },
    attempts: [{ id: 'a1', answers: { q1: 'private response' }, score: 7, feedback: 'private feedback' }],
    note: 'private annotation', materials: [{ id: 'source', name: 'Paper', path: 'paper.md' }], children: [] }] },
  private: { collapsed: true }, material: [{ text: 'retained original material' }] }];
async function environment(t) {
  const r = await room(t), a = await r.member('admin'); a.announce('Admin', 0);
  return { r, a, w: a.workflows };
}
test('interrupted migration resumes idempotently; archives preserve unsupported assessments and private annotations', async t => {
  const { w } = await environment(t); let crash = true;
  const migration = new WorkflowMigration(w, { readSources: async () => source(), step: async step => {
    if (step === 'backed-up' && crash) { crash = false; throw new Error('simulated interruption'); }
  } });
  const preview = await migration.preview(); assert.equal(preview.targetCount, 2);
  await assert.rejects(() => migration.prepare(), /interruption/);
  assert.equal(w.checkpoint, null); assert.equal(w.manifests.size, 0);
  const first = await migration.prepare(), second = await migration.prepare(); assert.deepEqual(first, second);
  await migration.verify(first.generation);
  const backupBytes = await fs.readFile(migration.file(first.generation, 'backup'), 'utf8');
  assert.equal(backupBytes.includes('private response'), false);
  const archive = open(JSON.parse(backupBytes).boxes, w.shared.device);
  assert.deepEqual(archive, source());
  const converted = JSON.parse(await fs.readFile(migration.file(first.generation, 'targets'), 'utf8'));
  assert.equal(converted.targets.find(p => p.id === 'legacyplan').items[0].policy, 'any');
  assert.equal(converted.targets.find(p => p.type === 'curriculum').mode, 'dynamic');
  assert.equal(JSON.stringify(converted).includes('private response'), false);
  await assert.rejects(() => migration.activate(first.generation, { directCreator: true }), /consumers are not ready/);
  assert.equal(w.checkpoint, null);
});
test('failed verification leaves originals active; creator-only atomic activation and recovery retain later writes', async t => {
  const { w } = await environment(t);
  const migration = new WorkflowMigration(w, { readSources: async () => source(), consumers: () => CONSUMERS });
  const { generation } = await migration.prepare(), targetFile = migration.file(generation, 'targets');
  const valid = await fs.readFile(targetFile, 'utf8');
  await fs.writeFile(targetFile, valid.replace('Research', 'Tampered'));
  await assert.rejects(() => migration.activate(generation, { directCreator: true }), /verification/);
  assert.equal(w.checkpoint, null); assert.equal(w.manifests.size, 0);
  await fs.writeFile(targetFile, valid);
  await assert.rejects(() => migration.activate(generation), /Creator/);
  await migration.activate(generation, { directCreator: true });
  await apply(w, 'edit', { workflow: 'legacyplan', patch: { title: 'After activation' } });
  const recordCount = Object.keys(w.storage.data.records).length;
  assert.equal((await migration.recover(generation)).action, 'retained-active-writes');
  assert.equal(w.head('legacyplan').record.plan.title, 'After activation');
  assert.equal(Object.keys(w.storage.data.records).length, recordCount);
  assert.equal((await migration.activate(generation, { directCreator: true })).duplicate, true);
  await w.close(); const restarted = await new WorkflowRuntime(w.shared).open(); t.after(() => restarted.close());
  assert.equal(restarted.head('legacyplan').record.plan.title, 'After activation');
  assert.equal(restarted.checkpoint.generation, generation);
});
test('source changes after preparation cannot be overwritten; staging crash never changes active generation', async t => {
  const { w } = await environment(t); let sources = source();
  const migration = new WorkflowMigration(w, { readSources: async () => sources, consumers: () => CONSUMERS,
    step: async step => { if (step === 'verified') throw new Error('crash before activation'); } });
  const { generation } = await migration.prepare();
  await assert.rejects(() => migration.activate(generation, { directCreator: true }), /before activation/);
  assert.equal(w.checkpoint, null);
  sources = source(); sources[0].content.updated = 100;
  await assert.rejects(() => migration.activate(generation, { directCreator: true }), /data changed/);
  assert.equal(w.manifests.size, 0);
});
test('the creator checkpoint is caught up before workflow records on a new compatible peer', async t => {
  const { r, a, w } = await environment(t), migration = new WorkflowMigration(w, { readSources: async () => source(), consumers: () => CONSUMERS });
  const { generation } = await migration.prepare(); await migration.activate(generation, { directCreator: true });
  const b = await r.member('late'); b.announce('Late', 1); const link = connect(a, b); t.after(() => link.close());
  await until(() => b.workflows.head('legacyplan'));
  assert.equal(b.workflows.checkpoint.generation, generation);
  assert.equal(b.workflows.head('legacyplan').record.plan.title, 'Research');
  assert.equal(JSON.stringify(b.workflows.storage.data.records).includes('private response'), false);
});
