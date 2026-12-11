'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { TaskStore } = require('../src/main/tasks');
const { ConversationStore } = require('../src/main/conversationState');
const state = text => ({ schema: 1, revision: 0, rules: [{ id: 'rule', text, source: 'direct_user', turn: 'first' }], edits: [], forgotten: [] });
async function fixture() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-conversation-')), root = path.join(tmp, 'vault');
  await fs.mkdir(root); return { tmp, root, tasks: new TaskStore(path.join(tmp, 'private')) };
}

test('exact rules survive restart and stay private to their vault and conversation', async t => {
  const { tmp, root, tasks } = await fixture(); t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  await new ConversationStore(tasks).handle(root, 'chat-one', 'conversation.write', { expected_revision: 0, state: state('Use #later.') });
  const restarted = new ConversationStore(new TaskStore(tasks.base));
  assert.equal((await restarted.handle(root, 'chat-one', 'conversation.read', {})).state.rules[0].text, 'Use #later.');
  assert.equal((await restarted.handle(root, 'chat-two', 'conversation.read', {})).state, null);
  const other = path.join(tmp, 'other'); await fs.mkdir(other);
  assert.equal((await restarted.handle(other, 'chat-one', 'conversation.read', {})).state, null);
  assert.deepEqual(await fs.readdir(root), []);
});

test('simultaneous stale edits cannot overwrite one another', async t => {
  const { tmp, root, tasks } = await fixture(); t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const store = new ConversationStore(tasks);
  const replies = await Promise.allSettled(['first', 'second'].map(text => store.handle(root, 'chat', 'conversation.write', { expected_revision: 0, state: state(text) })));
  assert.equal(replies.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(replies.find(r => r.status === 'rejected').reason.message, /changed/);
  assert.equal((await store.handle(root, 'chat', 'conversation.read', {})).state.revision, 1);
});

test('conversation recovery shares the stable vault identity', async t => {
  const { tmp, root, tasks } = await fixture(); t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  await new ConversationStore(tasks).handle(root, 'chat', 'conversation.write', { expected_revision: 0, state: state('Keep this rule.') });
  const moved = path.join(tmp, 'moved'); await fs.rename(root, moved);
  const restarted = new ConversationStore(new TaskStore(tasks.base));
  assert.equal((await restarted.handle(moved, 'chat', 'conversation.read', {})).state.rules[0].text, 'Keep this rule.');
});

test('an expired vault owner cannot commit conversation state', async t => {
  const { tmp, root, tasks } = await fixture(); t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const store = new ConversationStore(tasks); let checks = 0;
  await assert.rejects(store.handle(root, 'chat', 'conversation.write', { expected_revision: 0, state: state('Wrong vault') }, () => { if (++checks > 1) throw new Error('Vault changed'); }), /Vault changed/);
  assert.equal((await store.handle(root, 'chat', 'conversation.read', {})).state, null);
});
