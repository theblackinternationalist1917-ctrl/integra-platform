'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');

async function fixture(t, seed = { 'Note.md': 'original' }) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-bridge-permissions-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  for (const [rel, bytes] of Object.entries(seed)) await fs.writeFile(path.join(root, rel), bytes);
  const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
  const store = await new DocStore(path.join(base, 'data')).open();
  const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
  const saved = [], errors = [], trashed = [];
  const bridge = new Bridge({ docs, store, vault, sweepMs: 60000, onError: e => errors.push(e),
    trash: async abs => { trashed.push(path.relative(root, abs)); await fs.rename(abs, path.join(base, `trash-${trashed.length}`)); },
    recover: async (rel, bytes, reason) => { saved.push({ rel, bytes: Buffer.from(bytes), reason }); } });
  await bridge.start();
  const state = { ready: true, hash: 'policy', locked: false, admin: false, readonly: new Set() };
  state.canWrite = id => !state.locked && (state.admin || !state.readonly.has(id));
  state.assertIndexMutation = (paths, options = {}) => {
    if (state.locked || (options.metadata && paths.some(rel => docs.live().some(([id, entry]) => entry.path === rel && state.readonly.has(id)))))
      throw new Error('Read only');
  };
  bridge.permissions = state;
  t.after(async () => { await bridge.stop({ flush: false }); await docs.close(); await vault.close(); await fs.rm(base, { recursive: true, force: true }); });
  return { base, root, vault, store, docs, bridge, state, saved, errors, trashed,
    id: docs.live().find(([, entry]) => entry.path === 'Note.md')?.[0],
    read: rel => fs.readFile(path.join(root, rel), 'utf8').catch(() => null) };
}

test('a member outside edit to read-only text is recovered privately and the approved text restored', async t => {
  const { root, docs, bridge, state, saved, errors, id, read } = await fixture(t);
  state.readonly.add(id);
  await fs.writeFile(path.join(root, 'Note.md'), 'malicious rewrite');
  await bridge.ensure('Note.md');
  assert.equal((await docs.text(id)).getText('body').toString(), 'original');
  assert.equal(await read('Note.md'), 'original');
  assert.equal(saved.length, 1); assert.equal(saved[0].bytes.toString(), 'malicious rewrite');
  assert.deepEqual(docs.live().map(([, entry]) => entry.path), ['Note.md']);
  assert.deepEqual(errors, []);
  await assert.rejects(bridge.applyEdit('Note.md', 'original', 'assistant rewrite'), /read only/);
});

test('administrators can edit read-only content, but an outside rename is not shared: the moved copy is left and named, the protected file restored', async t => {
  const { root, docs, bridge, state, id, read } = await fixture(t);
  state.readonly.add(id); state.admin = true;
  await fs.writeFile(path.join(root, 'Note.md'), 'admin edit');
  await bridge.ensure('Note.md');
  assert.equal((await docs.text(id)).getText('body').toString(), 'admin edit');
  await fs.rename(path.join(root, 'Note.md'), path.join(root, 'Moved.md'));
  await bridge.reconcile();
  assert.equal(docs.entry(id).path, 'Note.md');
  assert.equal(await read('Note.md'), 'admin edit');
  assert.equal(await read('Moved.md'), 'admin edit', 'the moved copy is never removed');
  assert.match(bridge.notShared.get('Moved.md'), /read-only shared file/);
  // From then on it is a file like any other here: shared as a new note, the protected one untouched.
  await bridge.reconcile();
  assert.equal(docs.entry(id).path, 'Note.md');
  assert.equal(bridge.notShared.size, 0);
});

test('lockdown blocks outside creation and deletion even for administrators while approved data can materialize', async t => {
  const { root, docs, bridge, state, id, read } = await fixture(t);
  state.locked = true; state.admin = true;
  await fs.unlink(path.join(root, 'Note.md'));
  await fs.writeFile(path.join(root, 'Unapproved.md'), 'new');
  await bridge.reconcile();
  assert.equal(docs.entry(id).deleted, false); assert.equal(await read('Note.md'), 'original');
  assert.deepEqual(docs.live().map(([, entry]) => entry.path), ['Note.md']);
  const doc = await docs.text(id); doc.getText('body').insert(0, 'approved: ');
  await bridge.stop();
  assert.equal(await read('Note.md'), 'approved: original');
});

test('a rejected blob replacement is recovered and never changes the approved index hash', async t => {
  const { root, docs, bridge, state, saved, read } = await fixture(t, { 'Paper.pdf': 'approved PDF' });
  const [id, entry] = docs.live()[0]; state.readonly.add(id);
  await fs.writeFile(path.join(root, 'Paper.pdf'), 'tampered PDF');
  await bridge.ensure('Paper.pdf');
  assert.equal(docs.entry(id).hash, entry.hash);
  await bridge.writeBlob(id, Buffer.from('approved PDF'));
  assert.equal(await read('Paper.pdf'), 'approved PDF');
  assert.equal(saved.length, 1); assert.equal(saved[0].bytes.toString(), 'tampered PDF');
});

test('permissions switching during document load cancels an assistant merge and a flush-free stop writes nothing stale', async t => {
  const { docs, bridge, state, id, read } = await fixture(t);
  const text = docs.text.bind(docs);
  docs.text = async fileId => { const doc = await text(fileId); state.hash = 'new policy'; return doc; };
  await assert.rejects(bridge.applyEdit('Note.md', 'original', 'crossed'), /permissions changed/);
  assert.equal((await text(id)).getText('body').toString(), 'original');
  (await text(id)).getText('body').insert(0, 'stale: ');
  await bridge.stop({ flush: false });
  assert.equal(await read('Note.md'), 'original');
});

test('stopping a pending folder scan cancels stale permission work without hiding other failures', async t => {
  for (const unexpected of [false, true]) {
    const { root, vault, docs, bridge, state, errors, read } = await fixture(t);
    await fs.writeFile(path.join(root, 'New.md'), 'outside creation');
    let entered, resume;
    const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { resume = resolve; });
    const reconcile = bridge.reconcile.bind(bridge);
    bridge.reconcile = async () => {
      entered(); await gate;
      if (unexpected) throw new Error('Disk read failed');
      return reconcile();
    };
    const scan = vault.onExternalChange(['New.md']);
    await started;
    state.ready = false;
    const stopped = bridge.stop({ flush: false });
    resume(); await scan; await stopped;
    assert.equal(await read('New.md'), 'outside creation');
    assert.equal(docs.live().some(([, entry]) => entry.path === 'New.md'), false);
    assert.deepEqual(errors.map(error => error.message), unexpected ? ['Disk read failed'] : []);
  }
});
