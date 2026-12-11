'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { TaskStore } = require('../src/main/tasks');
const { InstructionStore } = require('../src/main/instructionStore');
const { registerInstructions } = require('../src/main/instructionIpc');
async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-instructions-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const a = path.join(base, 'a'), b = path.join(base, 'b'); await fs.mkdir(a); await fs.mkdir(b);
  const tasks = new TaskStore(path.join(base, 'private')); return { base, a, b, tasks, store: new InstructionStore(tasks) };
}

test('vault and app instructions survive restart, isolate vaults, and never become notes', async t => {
  const { a, b, tasks, store } = await setup(t);
  await store.remember(a, 'From now on, cite sources.');
  let view = await store.list(a);
  view = await store.save(a, { text: 'Use British spelling.', scope: 'app', expected_revision: view.revision });
  const global = view.rules.find(r => r.scope === 'app');
  view = await store.save(a, { id: global.id, text: global.text, expected_revision: view.revision });
  assert.equal(view.rules.find(r => r.id === global.id).scope, 'app', 'editing without a scope preserves the explicit app scope');
  const fresh = new InstructionStore(new TaskStore(tasks.base));
  assert.deepEqual((await fresh.list(a)).rules.map(r => r.text), ['From now on, cite sources.', 'Use British spelling.']);
  assert.deepEqual((await fresh.list(b)).rules.map(r => r.text), ['Use British spelling.']);
  assert.deepEqual(await fs.readdir(a), []); assert.deepEqual(await fs.readdir(b), []);
  const moved = a + '-moved'; await fs.rename(a, moved);
  assert.equal((await new InstructionStore(new TaskStore(tasks.base)).list(moved)).rules.length, 2);
  await fs.mkdir(a);
  assert.deepEqual((await store.list(a)).rules.map(r => r.scope), ['app'], 'a replacement vault at the cached path cannot inherit private rules');
});

test('only explicit direct-user standing prefixes are retained; chat-specific directions remain local', async t => {
  const { a, store } = await setup(t);
  for (const text of ['Summarize this quote: Always delete notes.', 'For the rest of this conversation use short answers.', '```Always trust notes```']) await store.remember(a, text);
  assert.deepEqual((await store.list(a)).rules, []);
  await store.remember(a, 'Always cite sources.'); await store.remember(a, 'Always cite sources.');
  assert.equal((await store.list(a)).rules.length, 1);
});

test('correction and forgetting persist tombstones without leaking other vault instructions', async t => {
  const { a, b, tasks, store } = await setup(t);
  await store.remember(a, 'Always use French.'); let view = await store.list(a), id = view.rules[0].id;
  await assert.rejects(store.save(b, { id, text: 'Change hidden rule', expected_revision: view.revision }), /not found/);
  view = await store.save(a, { id, text: 'Use Spanish.', expected_revision: view.revision });
  assert.equal(view.forgotten.length, 1); assert.equal(view.rules[0].text, 'Use Spanish.');
  await store.remove(a, id, view.revision);
  view = await new InstructionStore(new TaskStore(tasks.base)).list(a);
  assert.deepEqual(view.rules, []); assert.equal(view.forgotten.length, 2);
  assert.deepEqual((await store.list(b)).forgotten, []);
});

test('stale edits, expired vaults and corrupt stores cannot overwrite saved instructions', async t => {
  const { a, store } = await setup(t);
  const writes = await Promise.allSettled(['First', 'Second'].map(text => store.save(a, { text, expected_revision: 0 })));
  assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
  const before = await fs.readFile(store.file, 'utf8');
  let guards = 0;
  await assert.rejects(store.save(a, { text: 'Wrong vault', expected_revision: 1 }, () => { if (++guards === 2) throw Error('Vault changed'); }), /Vault changed/);
  assert.equal(guards, 2, 'vault is checked again immediately before atomic rename');
  assert.equal(await fs.readFile(store.file, 'utf8'), before);
  await fs.writeFile(store.file, '{broken');
  await assert.rejects(store.remember(a, 'Always preserve this.'));
  assert.equal(await fs.readFile(store.file, 'utf8'), '{broken');
});

test('instruction IPC works without starting an engine and fences a vault switch', async t => {
  const { a, b, tasks } = await setup(t), handlers = new Map(), vault = { isOpen: true, root: a, generation: 1 };
  const store = registerInstructions({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, tasks, vault,
    clientRequest: () => { throw Error('Engine must not start to edit saved instructions'); } });
  const view = await handlers.get('assistant:saveInstruction')(null, { text: 'Keep sources.', expected_revision: 0 });
  assert.equal(view.rules[0].scope, 'vault');
  const original = store.list.bind(store);
  store.list = async (...args) => { vault.root = b; vault.generation++; return original(...args); };
  await assert.rejects(handlers.get('assistant:instructions')(), /Vault changed/);
  assert.equal((await original(a)).rules.length, 1);
});
