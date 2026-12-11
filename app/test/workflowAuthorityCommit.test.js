'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), Module = require('node:module');
const acl = require('../src/main/privateAcl'), load = Module._load;
let prepare = async () => {}, place = async () => {};
Module._load = function (name, parent, ...rest) {
  if (name === '../privateAcl' && parent?.filename === path.resolve(__dirname, '../src/main/collab/privateFile.js'))
    return { ...acl, makePrivate: async file => { await acl.makePrivate(file); await prepare(file); },
      placePrivate: async (temp, file) => { await place(file); return acl.placePrivate(temp, file); } };
  return load.call(this, name, parent, ...rest);
};
const { setup, operationId } = require('./workflowSupport');
const { WorkflowRuntime } = require('../src/main/workflows/runtime');
const { hash } = require('../src/main/workflows/crypto');
const { writePrivateJson } = require('../src/main/collab/privateFile');
Module._load = load;
const gate = () => { let release; const promise = new Promise(r => { release = r; }); return { promise, release }; };
const journal = w => path.join(w.storage.dir, 'journal.json');
function edit(w, id, title) {
  return w.apply({ operationId: operationId(), action: 'edit', workflow: id, expectedRevision: w.head(id).record.plan.revision, patch: { title } });
}

test('a real lockdown during ACL preparation rejects and retains late work without installing or publishing it', async t => {
  const { a, id } = await setup(t, 0), w = a.workflows, before = w.head(id).record.plan.title;
  let changed = false, published = 0;
  w.on('record', raw => { if (raw.kind === 'manifest' && raw.plan.title === 'late work') published++; });
  prepare = async file => { if (!changed && file.startsWith(`${journal(w)}.`)) { changed = true; await a.changePermissions({ locked: true }); } };
  t.after(() => { prepare = async () => {}; });
  await assert.rejects(edit(w, id, 'late work'), /authority changed/);
  assert.equal(a.permissions.locked, true); assert.equal(w.head(id).record.plan.title, before); assert.equal(published, 0);
  const saved = JSON.parse(await fs.readFile(journal(w), 'utf8'));
  assert.ok(!Object.values(saved.records).some(r => r.kind === 'manifest' && r.plan.title === 'late work'));
  assert.ok(Object.values(saved.rejected).some(r => r.packet.plan?.title === 'late work'));
  prepare = async () => {};
  await w.close(); const next = await new WorkflowRuntime(a).open(); a.workflows = next;
  assert.equal(next.head(id).record.plan.title, before);
});

test('a permission transition waits for an installation already inside its commit boundary', async t => {
  const { a, id } = await setup(t, 0), w = a.workflows, held = gate(), reached = gate(); let first = true;
  place = async file => { if (first && file === journal(w)) { first = false; reached.release(); await held.promise; } };
  t.after(() => { place = async () => {}; held.release(); });
  const saving = edit(w, id, 'committed before lock'); await reached.promise;
  let locked = false; const locking = a.changePermissions({ locked: true }).then(() => { locked = true; });
  await new Promise(setImmediate); assert.equal(locked, false); assert.equal(a.permissions.locked, false);
  held.release(); await saving; await locking;
  assert.equal(w.head(id).record.plan.title, 'committed before lock'); assert.equal(a.permissions.locked, true);
});

test('post-placement fence failure rolls back the journal and never publishes the record', async t => {
  const { a, id } = await setup(t, 0), w = a.workflows, before = w.head(id).record.plan.title; let first = true;
  place = async file => { if (first && file === journal(w)) { first = false; a.authority.revision++; } };
  t.after(() => { place = async () => {}; });
  await assert.rejects(edit(w, id, 'rejected after placement'), /authority changed/);
  const saved = JSON.parse(await fs.readFile(journal(w), 'utf8'));
  assert.ok(!Object.values(saved.records).some(r => r.plan?.title === 'rejected after placement'));
  assert.equal(w.head(id).record.plan.title, before);
});

test('an interrupted journal installation restores its last committed generation on restart', async t => {
  const { a, id } = await setup(t, 0), w = a.workflows;
  const previous = JSON.parse(await fs.readFile(journal(w), 'utf8')), original = w.head(id).record.plan.title;
  await edit(w, id, 'unfinished installation');
  const packet = w.head(id).record;
  await w.close();
  // Model a crash after journal placement but before clearing the durable intent.
  await writePrivateJson(path.join(w.storage.dir, 'commit.json'), { version: 1, previous, packet });
  const next = await new WorkflowRuntime(a).open(); a.workflows = next;
  assert.equal(next.head(id).record.plan.title, original);
  assert.ok(!Object.values(next.storage.data.records).some(r => r.plan?.title === 'unfinished installation'));
  assert.ok(Object.values(next.storage.data.rejected).some(r => r.packet.plan?.title === 'unfinished installation'));
  assert.equal(next.head(id).heads[0], hash(next.head(id).record));
  await assert.rejects(fs.access(path.join(w.storage.dir, 'commit.json')), /ENOENT/);
});
