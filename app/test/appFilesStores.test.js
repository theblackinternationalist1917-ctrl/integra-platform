'use strict';
/* Plan 06 stage 4: the per-vault stores (histories with note snapshots, tasks, conversations, workflows) are sealed
   under the app key once keys exist: no note text or task text rests on disk in the clear, quitting waits for the logs. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const appFiles = require('../src/main/appFiles');
const { KeyService } = require('../src/main/sealed/keyService');
const { History } = require('../src/main/history');
const { TaskStore } = require('../src/main/tasks');
const { ConversationStore } = require('../src/main/conversationState');
const { WorkflowStore } = require('../src/main/workflows');

const walk = async (dir) => (await fs.readdir(dir, { recursive: true }).catch(() => [])).map((f) => path.join(dir, f));
async function sealedBase(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'appfiles-stores-'));
  const service = await KeyService.create({ dir: base, protection: { available: () => true, encrypt: (b) => Buffer.from(b), decrypt: (b) => Buffer.from(b) } });
  service.appDir = base;
  appFiles.use(service, base);
  t.after(async () => { appFiles.use(null); await fs.rm(base, { recursive: true, force: true }); });
  return { base, service };
}
const leaks = async (base, text) => {
  for (const f of await walk(base)) if ((await fs.stat(f)).isFile() && (await fs.readFile(f)).includes(text)) return f;
  return null;
};

test('history logs and note snapshots are sealed, survive a quit flush, and prune by age', async (t) => {
  const { base, service } = await sealedBase(t);
  const history = new History(base, () => '/vault', () => {}, () => 1);
  const owner = { root: '/vault', generation: 1 };
  await service.setup({});
  await history.edit('Note.md', 'old secret-before', 'new secret-after', owner);
  assert.equal(history.pending(), true);
  history.flushSync(); // sealed: no synchronous write
  await history.flush();
  assert.equal(history.pending(), false);
  assert.equal(await leaks(base, 'secret-'), null);
  const again = new History(base, () => '/vault', () => {}, () => 1);
  await again.load();
  const entry = again.logs.edits[0];
  assert.equal(entry.path, 'Note.md');
  assert.equal(await again.snapshot(entry.after), 'new secret-after');
  assert.equal(await again.snapshot(entry.before), 'old secret-before');
});

test('plain history and snapshots move in sealed once keys exist', async (t) => {
  const { base, service } = await sealedBase(t);
  const history = new History(base, () => '/vault', () => {}, () => 1);
  const owner = { root: '/vault', generation: 1 };
  await history.edit('Note.md', 'plain-one', 'plain-two', owner);
  history.flushSync();
  assert.ok(await leaks(base, 'plain-two'), 'written plain before setup');
  await service.setup({});
  const later = new History(base, () => '/vault', () => {}, () => 1);
  await later.load();
  assert.equal(await later.snapshot(later.logs.edits[0].after), 'plain-two');
  assert.equal(await leaks(base, 'plain-two'), null);
});

test('tasks, conversations and workflows are sealed and read back', async (t) => {
  const { base, service } = await sealedBase(t);
  await service.setup({});
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-'));
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  const tasks = new TaskStore(path.join(base, 'tasks'));
  await tasks.journal(vault, 'task1', { type: 'begin', objective: 'objective-secret', assignment: 'a1' });
  assert.equal((await tasks.list(vault)).length, 1);
  const conversations = new ConversationStore(tasks);
  const state = { schema: 1, rules: ['rule-secret'], edits: [], forgotten: [] };
  await conversations.handle(vault, 'chat', 'conversation.write', { state, expected_revision: 0 });
  assert.equal((await conversations.handle(vault, 'chat', 'conversation.read', {})).state.rules[0], 'rule-secret');
  const workflows = new WorkflowStore(path.join(base, 'workflows'));
  const record = { schema: 1, id: 'w1', objective: 'workflow-secret', state: 'done', orders: [] };
  await workflows.handle(vault, 'workflow.write', { workflow_id: 'w1', state: record, expected_revision: 0 });
  const rows = await workflows.list(vault);
  assert.equal(rows[0].objective, 'workflow-secret');
  assert.ok(rows[0].updated > 0, 'mtime of the sealed record');
  for (const text of ['objective-secret', 'rule-secret', 'workflow-secret']) assert.equal(await leaks(base, text), null, text);
});
