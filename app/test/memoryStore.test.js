'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { createHash } = require('node:crypto');
const { TaskStore } = require('../src/main/tasks');
const { MemoryStore } = require('../src/main/memoryStore');
const digest = text => createHash('sha256').update(text).digest('hex');
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-memory-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const a = path.join(base, 'A'), b = path.join(base, 'B'); await fs.mkdir(a); await fs.mkdir(b);
  const tasks = new TaskStore(path.join(base, 'private'));
  let content = 'The meeting is Tuesday.', unsaved = false, exists = true;
  const read = async p => ({ path: p, exists, content, revision: digest(content), editor_revision: unsaved ? 'other' : null });
  const store = new MemoryStore(tasks, read);
  return { a, b, base, tasks, store, read, update: (s, dirty = false, found = true) => { content = s; unsaved = dirty; exists = found; } };
}
const personal = (revision, text = 'Preferred name is Jo', scope = 'vault') => ({ text, scope, expected_revision: revision });
test('facts survive restart, scopes stay private, copies and replaced directories get no vault facts', async t => {
  const h = await fixture(t);
  let value = await h.store.save(h.a, personal(0));
  value = await h.store.save(h.a, personal(value.revision, 'Language is English', 'app'));
  assert.equal((await new MemoryStore(h.tasks, h.read).list(h.a)).facts.length, 2);
  assert.deepEqual((await h.store.list(h.b)).facts.map(r => r.text), ['Language is English']);
  const moved = path.join(h.base, 'Moved'); await fs.rename(h.a, moved);
  assert.equal((await h.store.list(moved)).facts.length, 2);
  await fs.mkdir(h.a);
  assert.equal((await h.store.list(h.a)).facts.length, 1);
  assert.deepEqual(await fs.readdir(h.b), [], 'no private state written into a shareable vault');
});
test('source revisions invalidate memory even if the old excerpt remains', async t => {
  const h = await fixture(t);
  let value = await h.store.save(h.a, { ...personal(0, 'Meeting Tuesday'), path: 'Schedule.md', quote: 'meeting is Tuesday' });
  const id = value.facts[0].id; assert.equal(value.facts[0].status, 'current');
  h.update('The meeting is Tuesday. CANCELLED.');
  value = await h.store.list(h.a); assert.equal(value.facts[0].status, 'stale');
  value = await h.store.save(h.a, { ...personal(value.revision, 'Meeting cancelled'), id, path: 'Schedule.md', quote: 'CANCELLED' });
  assert.equal(value.facts[0].status, 'current'); assert.equal(value.facts[0].text, 'Meeting cancelled');
  h.update('', false, false); assert.equal((await h.store.list(h.a)).facts[0].status, 'missing');
});
test('stale edits, forged excerpts, dirty buffers and cross-vault sources cannot save', async t => {
  const h = await fixture(t);
  await h.store.save(h.a, personal(0));
  await assert.rejects(h.store.save(h.a, personal(0, 'Old edit')), /reload/);
  await assert.rejects(h.store.save(h.a, { ...personal(1), path: 'A.md', quote: 'Invented' }), /absent/);
  await assert.rejects(async () => h.store.save(h.a, { ...personal(1, 'Fact', 'app'), path: 'A.md', quote: 'Tuesday' }), /belong/);
  h.update('Tuesday', true);
  await assert.rejects(h.store.save(h.a, { ...personal(1), path: 'A.md', quote: 'Tuesday' }), /Save the source/);
  assert.equal((await h.store.list(h.a)).revision, 1);
});
test('forget is durable, excludes inaccessible ids and fences a delayed source read', async t => {
  const h = await fixture(t);
  const value = await h.store.save(h.a, personal(0));
  await assert.rejects(h.store.remove(h.b, value.facts[0].id, 1), /not found/);
  const next = await h.store.remove(h.a, value.facts[0].id, 1); assert.deepEqual(next.facts, []);
  let valid = true;
  h.store.read = async p => { valid = false; return h.read(p); };
  await assert.rejects(h.store.save(h.a, { ...personal(2), path: 'A.md', quote: 'Tuesday' }, () => { if (!valid) throw Error('Vault changed'); }), /Vault changed/);
  assert.equal((await h.store.list(h.a)).revision, 2);
});
