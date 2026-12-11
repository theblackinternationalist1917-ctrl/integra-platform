'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaskStore, SCHEMA } = require('../src/main/tasks');

const plain = value => JSON.parse(JSON.stringify(value));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'integra-tasks-'));
const begin = (assignment = 't1') => ({ type: 'begin', objective: 'Compile three notes', request: 'Compile three notes', assignment, criteria: { artifacts: ['a.md'] } });

test('a journal is on disk before it is answered, and a restart finds the running task interrupted', async () => {
  const base = temp(), store = new TaskStore(base);
  await store.journal('/vault', 'task-1', begin(), { chat: 'c1' });
  assert.deepEqual(await store.journal('/vault', 'task-1', { type: 'intent', op_id: 'op1', kind: 'vault.apply', assignment: 't1', intent: { path: 'a.md' } }), { ok: true });
  const onDisk = JSON.parse(fs.readFileSync(store.file('/vault'), 'utf8'));
  assert.equal(onDisk.schema, SCHEMA);
  assert.equal(onDisk.tasks['task-1'].actions[0].outcome, null);           // the intent, before any outcome
  const reopened = new TaskStore(base);                                    // the app started again
  const record = await reopened.read('/vault', 'task-1');
  assert.equal(record.state, 'interrupted');
  assert.equal(record.chat, 'c1');
  assert.equal(record.vault_root, '/vault');
  assert.equal(record.assignments[0].status, 'interrupted');
  // Reopened without running anything: the record is as it was left, and listing it changes nothing.
  assert.equal((await reopened.list('/vault'))[0].state, 'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(store.file('/vault'), 'utf8')).tasks['task-1'].actions.length, 1);
});

test('cancellation fences new intents and dispatches, but a late outcome is still recorded', async () => {
  const store = new TaskStore(temp());
  await store.journal('/vault', 'task-1', begin());
  await store.journal('/vault', 'task-1', { type: 'intent', op_id: 'op1', kind: 'vault.apply', assignment: 't1', intent: {} });
  await store.cancel('/vault', 'task-1', 't1');
  assert.equal(await store.fenced('/vault', 'task-1', 'op1'), true);
  assert.deepEqual(await store.journal('/vault', 'task-1', { type: 'intent', op_id: 'op2', kind: 'vault.apply', assignment: 't1', intent: {} }), { refused: 'cancelled' });
  await store.journal('/vault', 'task-1', { type: 'outcome', op_id: 'op1', outcome: { status: 'applied' } });
  const record = await store.read('/vault', 'task-1');
  assert.deepEqual(record.actions.map(a => [a.op_id, a.outcome?.status]), [['op1', 'applied']]);
  // A turn resuming the task begins a new assignment, which may act again.
  await store.journal('/vault', 'task-1', begin('t2'));
  assert.deepEqual(await store.journal('/vault', 'task-1', { type: 'intent', op_id: 'op2', kind: 'vault.apply', assignment: 't2', intent: {} }), { ok: true });
});

test('usage accumulates across turns, unknown cost stays unknown, and states are checked', async () => {
  const store = new TaskStore(temp());
  await store.journal('/v', 'k', begin());
  await store.journal('/v', 'k', { type: 'usage', requests: 3, input_tokens: 100, output_tokens: 10, usd_known: 0.001, cost_complete: true });
  await store.journal('/v', 'k', { type: 'usage', requests: 1, input_tokens: 5, output_tokens: 1, usd_known: 0, cost_complete: false });
  await assert.rejects(store.journal('/v', 'k', { type: 'state', state: 'done-ish' }));
  await store.journal('/v', 'k', { type: 'state', state: 'incomplete', assignment: 't1', missing: ['a.md'] });
  const record = await store.read('/v', 'k');
  assert.deepEqual(record.usage, { requests: 4, input_tokens: 105, output_tokens: 11, usd_known: 0.001, cost_complete: false });
  assert.equal(record.state, 'incomplete');
  assert.deepEqual(record.missing, ['a.md']);
  await assert.rejects(store.journal('/v', 'other', { type: 'intent', op_id: 'x' }), /Unknown task/);
});

test('a store written by a newer Integra is refused, not rewritten', async () => {
  const base = temp(), store = new TaskStore(base);
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(store.file('/v'), JSON.stringify({ schema: SCHEMA + 1, tasks: {} }));
  await assert.rejects(store.read('/v', 'x'), /newer Integra/);
  assert.equal(JSON.parse(fs.readFileSync(store.file('/v'), 'utf8')).schema, SCHEMA + 1);
});

function loadEngine(tasks) {
  const vm = require('node:vm');
  const handlers = new Map(), clients = [];
  class Client {
    constructor(command, options) { this.options = options; this.requests = []; clients.push(this); }
    async hello() { return { protocol: 2, capabilities: ['host_callbacks', 'tasks'] }; }
    async request(op, args) {
      this.requests.push({ op, args });
      return op === 'session.open' ? { session_id: 's' + clients.length } : op === 'turn' ? { turn_id: 'turn-' + this.requests.length } : {};
    }
    close() { this.failed = true; }
  }
  class VaultHost { constructor() { this.buffers = new Map(); this.undo = new Map(); } invalidate() {} async handle() { return { ok: true }; } }
  const electron = { ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, app: { getPath: () => '/fixture/private-data' } };
  const module = { exports: {} };
  const filename = path.join(__dirname, '../src/main/engineIpc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, URL, structuredClone, process: { env: { INTEGRA_ENGINE: '/fake-engine' }, argv: [] }, setTimeout, clearTimeout,
    require: name => ({ electron, './engineClient': { EngineClient: Client }, './vaultHost': { VaultHost },
      './localCredentials': { createCredentialStore: () => ({}), DEFAULT_PROVIDER: 'https://opencode.ai/zen/go/v1', DEFAULT_JEV: 'https://api.typesafe.ai', EXPAND: { name: 'EXPAND_API_KEY', url: 'https://api.expand.ai' } },
      './windowEvents': { sendToWindow: () => {} } })[name] || require(name.startsWith('./') ? path.join(__dirname, '../src/main', name) : name),
  }, { filename });
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const engine = module.exports.registerEngine({ vault, index: {}, getWindow: () => ({}), loadState: async () => ({}), saveState: async () => {},
    credentialStore: { environment: async () => ({}) }, tasks });
  return { handlers, clients, engine };
}

test('a turn whose engine dies is interrupted, and the next turn of the chat continues that task', async () => {
  const store = new TaskStore(temp());
  const { handlers, clients } = loadEngine(store);
  await handlers.get('assistant:turn')(null, 'Compile three notes', {});
  const open = clients[0].requests.find(r => r.op === 'session.open');
  assert.ok(open.args.capabilities.includes('task.read') && open.args.capabilities.includes('task.journal'));
  const turn = clients[0].requests.find(r => r.op === 'turn');
  const id = turn.args.task.id;
  // The engine journals through the host: begin, then an intent, as tasks.py does.
  const onHost = clients[0].options.onHost;
  await onHost({ session_id: 's1', name: 'task.journal', arguments: { task_id: id, entry: begin(turn.args.task.id && 'turn-2') } });
  await onHost({ session_id: 's1', name: 'task.journal', arguments: { task_id: id, entry: { type: 'intent', op_id: 'op1', kind: 'vault.apply', assignment: 'turn-2', intent: { path: 'a.md' } } } });
  clients[0].options.onEvent({ type: 'unavailable', message: 'Assistant engine stopped.' });     // the engine crashed
  clients[0].failed = true;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await store.read('/vault', id)).state, 'interrupted');
  await handlers.get('assistant:turn')(null, 'Please continue', {});
  assert.equal(clients[1].requests.find(r => r.op === 'turn').args.task.id, id);
  await handlers.get('assistant:turn')(null, 'Something else', {});
  assert.notEqual(clients[1].requests.filter(r => r.op === 'turn')[1].args.task.id, id);
});

test('stopping a turn fences its task before the engine is told', async () => {
  const store = new TaskStore(temp());
  const { handlers, clients } = loadEngine(store);
  await handlers.get('assistant:turn')(null, 'Compile', {});
  const { id } = clients[0].requests.find(r => r.op === 'turn').args.task;
  const onHost = clients[0].options.onHost;
  await onHost({ session_id: 's1', name: 'task.journal', arguments: { task_id: id, entry: begin('turn-2') } });
  await onHost({ session_id: 's1', name: 'task.journal', arguments: { task_id: id, entry: { type: 'intent', op_id: 'op1', kind: 'vault.apply', assignment: 'turn-2', intent: {} } } });
  await handlers.get('assistant:cancel')();
  assert.deepEqual(plain(await onHost({ session_id: 's1', name: 'vault.apply', arguments: { path: 'a.md', task_id: id, op_id: 'op1' } })),
    { ok: false, message: 'The task was cancelled' });
  assert.deepEqual(await onHost({ session_id: 's1', name: 'task.journal', arguments: { task_id: id, entry: { type: 'intent', op_id: 'op2', kind: 'vault.apply', assignment: 'turn-2', intent: {} } } }),
    { refused: 'cancelled' });
  assert.ok(clients[0].requests.some(r => r.op === 'cancel'));
});

test('renaming a vault retains its tasks; another directory at the old path has none', async () => {
  const base = temp(), root = path.join(base, 'vault'), moved = path.join(base, 'moved');
  fs.mkdirSync(root); const store = new TaskStore(path.join(base, 'private'));
  await store.journal(root, 'one', begin());
  fs.renameSync(root, moved);
  assert.equal((await new TaskStore(store.base).read(moved, 'one')).id, 'one');
  fs.mkdirSync(root);
  assert.equal(await new TaskStore(store.base).read(root, 'one'), null);
});

test('cross-device relocation is explicit and refuses a still-existing source', async () => {
  const base = temp(), root = path.join(base, 'vault'), moved = path.join(base, 'moved');
  fs.mkdirSync(root); fs.mkdirSync(moved); const store = new TaskStore(path.join(base, 'private'));
  await store.journal(root, 'one', begin());
  await assert.rejects(store.relocate(moved, root), /still exists/);
  fs.rmdirSync(root);
  await store.relocate(moved, root);
  assert.equal((await new TaskStore(store.base).read(moved, 'one')).id, 'one');
});

test('review content and exact approval binding survive a host restart', async () => {
  const base = temp(), store = new TaskStore(base);
  await store.journal('/vault', 'review', begin());
  await store.journal('/vault', 'review', { type: 'proposal', proposal_id: 'hash-a', proposal: { path: 'a.md', new_text: 'exact content' } });
  await store.journal('/vault', 'review', { type: 'approval', binding: 'exact-action', approved: true });
  const reopened = new TaskStore(base);
  assert.equal((await reopened.read('/vault', 'review')).proposals['hash-a'].new_text, 'exact content');
  assert.equal((await reopened.read('/vault', 'review')).approvals['exact-action'], true);
  await reopened.journal('/vault', 'review', { type: 'proposal', proposal_id: 'hash-b', proposal: { path: 'a.md', new_text: 'different content' } });
  assert.equal((await reopened.read('/vault', 'review')).proposals['hash-a'], undefined);
});

test('course effects have durable intent before dispatch and unknown outcome on failure', async () => {
  const { effect } = require('../src/main/taskControls');
  const store = new TaskStore(temp()); let seen;
  await effect(store, '/vault', 'courses.write', { request: 'A course' }, async () => {
    const [record] = await store.list('/vault'); seen = await store.read('/vault', record.id);
    assert.equal(seen.actions[0].outcome, null);
    return { id: 'course-one' };
  });
  assert.equal((await store.read('/vault', seen.id)).state, 'completed');
  await assert.rejects(effect(store, '/vault', 'courses.submit', { id: 'course-one' }, async () => { throw new Error('lost reply'); }), /lost reply/);
  const rows = await store.list('/vault'), failed = rows.find(r => r.state === 'incomplete');
  assert.equal((await store.read('/vault', failed.id)).actions[0].outcome.status, 'unknown');
});
