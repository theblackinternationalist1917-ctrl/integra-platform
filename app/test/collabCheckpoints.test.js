'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const { Checkpoints, captureCheckpoint } = require('../src/main/collab/checkpoints');
const { digest } = require('../src/main/collab/permissions');
const { assertPrivate, loosen, tighten } = require('./privateFixture');

async function cache(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-checkpoints-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return new Checkpoints(dir).open();
}

test('duplicate checkpoint receipts preserve a concurrently opened reader inode', async t => {
  const checkpoints = await cache(t), bytes = Buffer.alloc(128 * 1024, 42);
  const ref = await checkpoints.put(bytes), handle = await fs.open(checkpoints.file(ref.hash), 'r');
  try {
    const original = await handle.stat();
    await Promise.all(Array.from({ length: 12 }, async () => {
      assert.deepEqual(await checkpoints.put(bytes), ref);
      assert.ok((await checkpoints.get(ref.hash)).equals(bytes));
    }));
    const after = await handle.stat(), stored = await fs.stat(checkpoints.file(ref.hash));
    assert.equal(after.nlink, 1, 'an authenticated reader must not see an unlinked cache file');
    assert.equal(stored.ino, original.ino, 'duplicates must retain the immutable checkpoint');
    assert.ok((await handle.readFile()).equals(bytes));
  } finally { await handle.close(); }
});

test('concurrent first receipts create one private immutable checkpoint', async t => {
  const checkpoints = await cache(t), bytes = Buffer.from('first baseline'), hash = digest(bytes);
  const refs = await Promise.all(Array.from({ length: 12 }, () => checkpoints.put(bytes, hash)));
  assert.ok(refs.every(ref => ref.hash === hash && ref.size === bytes.length));
  assert.deepEqual(await fs.readdir(checkpoints.dir), [hash]);
  const stat = await fs.stat(checkpoints.file(hash));
  assert.equal(stat.nlink, 1); await assertPrivate(checkpoints.file(hash));
  assert.ok((await checkpoints.get(hash)).equals(bytes));
});

test('duplicate receipts refuse nonprivate cache files, and a damaged one is fetched again', async t => {
  const checkpoints = await cache(t), bytes = Buffer.from('approved baseline'), hash = digest(bytes);
  await checkpoints.put(bytes);
  await loosen(checkpoints.file(hash));
  await assert.rejects(checkpoints.put(bytes), /Invalid checkpoint file/);
  await tighten(checkpoints.file(hash));
  // Damaged (a crash mid-write): read as missing, so a member's copy can replace it.
  await fs.writeFile(checkpoints.file(hash), 'damaged baseline');
  assert.equal(await checkpoints.get(hash), null);
  await checkpoints.put(bytes);
  assert.equal(await fs.readFile(checkpoints.file(hash), 'utf8'), 'approved baseline');
});

test('fresh policy checkpoints discard deleted identities while retaining visible content', async t => {
  const checkpoints = await cache(t), live = 'ab'.repeat(16), deleted = 'cd'.repeat(16);
  const body = new Y.Doc(); body.getText('body').insert(0, 'Retained text');
  const entries = new Map([[live, { path: 'Live.md', kind: 'text', deleted: false }],
    [deleted, { path: 'Deleted.md', kind: 'text', deleted: true }]]);
  const docs = { files: entries, entry: id => entries.get(id), layout: () => new Map([[live, 'Live.md']]),
    emptyFolders: () => [], devices: new Map(), members: new Map(),
    live: () => [[live, entries.get(live)]], text: async () => body };
  const cut = await captureCheckpoint(docs, checkpoints), index = new Y.Doc(), restored = new Y.Doc();
  try {
    Y.applyUpdate(index, await checkpoints.get(cut.index.hash));
    assert.deepEqual([...index.getMap('files').keys()], [live]);
    assert.deepEqual(Object.keys(cut.docs), [live]);
    Y.applyUpdate(restored, await checkpoints.get(cut.docs[live].hash));
    assert.equal(restored.getText('body').toString(), 'Retained text');
  } finally { body.destroy(); index.destroy(); restored.destroy(); }
});
