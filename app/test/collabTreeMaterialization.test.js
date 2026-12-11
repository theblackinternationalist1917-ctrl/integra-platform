'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { room, connect, until } = require('./collabRoom');
const { Vault } = require('../src/main/vault');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');
const { writePrivateJson } = require('../src/main/collab/privateFile');
const { permissionStatus } = require('../src/main/collab/servicePermissions');
const reconcile = bridge => bridge.queue(() => bridge.reconcile());
async function converged(check, members) {
  try { await until(check); } catch (error) {
    error.message += '\n' + JSON.stringify(members.map(s => ({ ready: s.permissions.ready,
      layout: [...s.docs.layout()], onDisk: [...s.bridge.onDisk], placement: [...s.bridge.materializationProblems],
      problems: (s.problems || []).map(e => e.message), disconnects: s.disconnects || [], peers: [...s.peers].map(p => ({ authed: p.authed, ready: p.policy.ready, index: p.indexSynced })) })));
    throw error;
  }
}
async function environment(t, seed) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-tree-')), root = path.join(dir, 'vault'), data = path.join(dir, 'data');
  await fs.mkdir(root);
  for (const [rel, text] of Object.entries(seed)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  const sessions = [];
  const open = async () => {
    const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
    const store = await new DocStore(data).open();
    const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open(), errors = [];
    const bridge = new Bridge({ vault, docs, store, trash: abs => fs.rm(abs), onError: e => errors.push(e), sweepMs: 100000 });
    await bridge.start(); clearInterval(bridge.sweepTimer); vault.onExternalChange = null;
    const session = { vault, store, docs, bridge, errors, close: async () => { await bridge.stop({ flush: false }); await docs.close(); await vault.close(); } };
    sessions.push(session); return session;
  };
  t.after(async () => { for (const s of sessions) await s.close().catch(() => {}); await fs.rm(dir, { recursive: true, force: true }); });
  return { root, data, open, read: rel => fs.readFile(path.join(root, rel), 'utf8').catch(() => null) };
}
const idOf = (s, rel) => s.docs.live().find(([, e]) => e.path === rel)?.[0];
async function newText(s, rel, text) {
  const id = s.docs.add(rel, 'text', {}, 'peer'), doc = await s.docs.text(id); doc.getText('body').insert(0, text); return id;
}

test('offline file versus subtree preserves every identity and byte, syncs unrelated work and admits a third member', async t => {
  const r = await room(t), a = await r.member('creator', { 'Anchor.md': 'anchor' }), b = await r.member('member');
  for (const s of [a, b]) s.on('peers', reason => { if (reason) (s.disconnects ||= []).push(reason); });
  let link = connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready);
  await until(async () => await b.read('Anchor.md') === 'anchor'); link.close();
  await a.write('Conflict.md', 'file body'); await a.bridge.ensure('Conflict.md');
  await fs.mkdir(path.join(b.root, 'Conflict.md')); await b.write('Conflict.md/Sub.md', 'subtree body'); await b.bridge.ensure('Conflict.md/Sub.md');
  const file = idOf(a, 'Conflict.md'), child = idOf(b, 'Conflict.md/Sub.md');
  link = connect(a, b);
  await converged(async () => await a.read('Conflict.md/Sub.md') === 'subtree body' && await b.read('Conflict (2).md') === 'file body', [a, b]);
  for (const s of [a, b]) {
    assert.equal(s.docs.layout().get(file), 'Conflict (2).md'); assert.equal(s.docs.layout().get(child), 'Conflict.md/Sub.md');
    assert.equal(await s.read('Conflict (2).md'), 'file body'); assert.equal((await fs.stat(path.join(s.root, 'Conflict.md'))).isDirectory(), true);
  }
  await a.write('Unrelated.md', 'still syncing'); await a.bridge.ensure('Unrelated.md');
  await until(async () => await b.read('Unrelated.md') === 'still syncing');
  await a.changePermissions({ memberPins: true });
  await until(() => b.permissions.ready && a.permissions.hash === b.permissions.hash);
  const c = await r.member('third'); connect(b, c);
  await until(async () => c.permissions.ready && await c.read('Conflict (2).md') === 'file body' && await c.read('Conflict.md/Sub.md') === 'subtree body');
  assert.deepEqual([...a.docs.layout()], [...c.docs.layout()]);
});

test('a local empty folder conflicts safely with a remote note and the empty folder is shared', async t => {
  const env = await environment(t, { 'Anchor.md': 'anchor' }), s = await env.open();
  await fs.mkdir(path.join(env.root, 'Empty.md')); await reconcile(s.bridge);
  assert.ok(s.docs.folders.has('Empty.md'));
  const id = await newText(s, 'Empty.md', 'remote note'); await reconcile(s.bridge);
  assert.equal(s.docs.layout().get(id), 'Empty (2).md'); assert.equal(await env.read('Empty (2).md'), 'remote note');
  assert.equal((await fs.stat(path.join(env.root, 'Empty.md'))).isDirectory(), true);
  assert.equal(s.bridge.materializationProblems.size, 0);
});

test('swapped paths and subtree-to-ancestor moves retain identities without overwriting bytes', async t => {
  const env = await environment(t, { 'A.md': 'A body', 'B.md': 'B body', 'Tree.md/Sub.md': 'child body' }), s = await env.open();
  const a = idOf(s, 'A.md'), b = idOf(s, 'B.md'), child = idOf(s, 'Tree.md/Sub.md');
  s.docs.index.transact(() => { s.docs.files.set(a, { path: 'B.md', kind: 'text' }); s.docs.files.set(b, { path: 'A.md', kind: 'text' }); s.docs.files.set(child, { path: 'Tree.md', kind: 'text' }); }, 'peer');
  await reconcile(s.bridge);
  assert.equal(await env.read('A.md'), 'B body'); assert.equal(await env.read('B.md'), 'A body'); assert.equal(await env.read('Tree.md'), 'child body');
  assert.equal(s.docs.live().length, 3); assert.equal(s.bridge.materializationProblems.size, 0);
});

test('a blocked placement preserves the source and allows unrelated imports and retries', async t => {
  const env = await environment(t, { 'Source.md': 'source body' }), s = await env.open(), id = idOf(s, 'Source.md');
  const rename = s.vault.rename.bind(s.vault); let blocked = true;
  s.vault.rename = async (...args) => { if (blocked && args[1] === 'Renamed.md') throw new Error('destination is temporarily locked'); return rename(...args); };
  s.docs.update(id, { path: 'Renamed.md' }, 'peer'); await reconcile(s.bridge);
  assert.equal(s.docs.entry(id).deleted, false); assert.ok(s.bridge.materializationProblems.has(id));
  const staged = s.bridge.onDisk.get(id); assert.equal(await env.read(staged), 'source body');
  await fs.writeFile(path.join(env.root, 'Unrelated.md'), 'new bytes'); await reconcile(s.bridge);
  assert.ok(idOf(s, 'Unrelated.md')); assert.equal(permissionStatus({ shared: { docs: s.docs, bridge: s.bridge } }).materializationReady, false);
  blocked = false; await reconcile(s.bridge);
  assert.equal(await env.read('Renamed.md'), 'source body'); assert.equal(s.bridge.materializationProblems.size, 0);
});

test('restart completes a staged move instead of importing it twice or deleting its identity', async t => {
  const env = await environment(t, { 'Source.md': 'uncommitted outside edit' }); let s = await env.open();
  const id = idOf(s, 'Source.md'), rename = s.vault.rename.bind(s.vault);
  s.vault.rename = async (...args) => { if (args[1] === 'Target.md') throw new Error('interrupt after staging'); return rename(...args); };
  s.docs.update(id, { path: 'Target.md' }, 'peer'); await reconcile(s.bridge); await s.close();
  s = await env.open(); await reconcile(s.bridge);
  assert.equal(await env.read('Target.md'), 'uncommitted outside edit'); assert.equal(s.docs.entry(id).deleted, false);
  assert.equal(s.docs.live().length, 1); assert.equal(s.bridge.materializationProblems.size, 0);
});

test('restart recognizes a completed placement whose intent was not yet cleared', async t => {
  const env = await environment(t, { 'Source.md': 'retained' }); let s = await env.open();
  const id = idOf(s, 'Source.md'); s.docs.update(id, { path: 'Target.md' }, 'peer');
  await s.bridge.stop({ flush: false });
  const stage = '.integra/layout/12345678-1234-1234-1234-123456789abc.md';
  await writePrivateJson(path.join(env.data, 'layout-moves.json'), { moves: [{ id, from: 'Source.md', stage, target: 'Target.md' }] });
  await s.vault.rename('Source.md', 'Target.md'); await s.close();
  s = await env.open(); await reconcile(s.bridge);
  assert.equal(await env.read('Target.md'), 'retained'); assert.equal(s.docs.live().length, 1); assert.equal(s.docs.entry(id).deleted, false);
});

test('an accepted empty-folder deletion is not reimported, and explorer moves update folder metadata', async t => {
  const env = await environment(t, {}), s = await env.open();
  await fs.mkdir(path.join(env.root, 'Old.md')); await reconcile(s.bridge);
  await s.vault.rename('Old.md', 'Moved.md'); await s.bridge.moved('Old.md', 'Moved.md');
  await reconcile(s.bridge);
  assert.ok(s.docs.folders.has('Moved.md')); assert.equal(s.docs.folders.has('Old.md'), false);
  s.docs.index.transact(() => s.docs.folders.delete('Moved.md'), 'peer');
  await reconcile(s.bridge); await reconcile(s.bridge);
  assert.equal(s.docs.folders.has('Moved.md'), false);
  await assert.rejects(fs.stat(path.join(env.root, 'Moved.md')), /ENOENT/);
});

test('a binary file/directory conflict remains available through a member after the creator goes offline', async t => {
  const r = await room(t), a = await r.member('creator', { 'Anchor.md': 'anchor' }), b = await r.member('member');
  for (const s of [a, b]) s.on('peers', reason => { if (reason) (s.disconnects ||= []).push(reason); });
  let link = connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready);
  await until(async () => await b.read('Anchor.md') === 'anchor'); link.close();
  await a.write('Paper.pdf', '%PDF-source-bytes'); await a.bridge.ensure('Paper.pdf');
  await fs.mkdir(path.join(b.root, 'Paper.pdf')); await b.write('Paper.pdf/Sub.md', 'child bytes'); await b.bridge.ensure('Paper.pdf/Sub.md');
  link = connect(a, b);
  await converged(async () => await a.read('Paper.pdf/Sub.md') === 'child bytes'
    && await a.read('Paper (2).pdf') === '%PDF-source-bytes' && await b.read('Paper (2).pdf') === '%PDF-source-bytes', [a, b]);
  await a.changePermissions({ memberPins: true }); await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  link.close(); await a.close();
  const c = await r.member('third'); connect(b, c);
  await until(async () => c.permissions.ready && await c.read('Paper (2).pdf') === '%PDF-source-bytes' && await c.read('Paper.pdf/Sub.md') === 'child bytes');
  assert.equal(c.bridge.materializationProblems.size, 0);
});

test('restart reconciles a partly placed batch without confusing a completed leaf with a pending stage', async t => {
  const env = await environment(t, { 'A.md': 'A', 'B.md': 'B' }); let s = await env.open();
  const a = idOf(s, 'A.md'), b = idOf(s, 'B.md'), rename = s.vault.rename.bind(s.vault);
  s.vault.rename = async (...args) => { if (args[1] === 'Y.md') throw new Error('partial batch interruption'); return rename(...args); };
  s.docs.update(a, { path: 'X.md' }, 'peer'); s.docs.update(b, { path: 'Y.md' }, 'peer'); await reconcile(s.bridge);
  assert.equal(await env.read('X.md'), 'A'); await s.close();
  s = await env.open(); await reconcile(s.bridge);
  assert.equal(await env.read('X.md'), 'A'); assert.equal(await env.read('Y.md'), 'B');
  assert.equal(s.docs.live().length, 2); assert.equal(s.docs.entry(a).deleted, false); assert.equal(s.docs.entry(b).deleted, false);
});

test('binary serving waits for a physical rename before reading the identity at its agreed path', async t => {
  const env = await environment(t, { 'Paper.pdf': '%PDF-retained' }), s = await env.open(), id = idOf(s, 'Paper.pdf');
  let release, reached; const held = new Promise(resolve => { release = resolve; }), staged = new Promise(resolve => { reached = resolve; });
  const rename = s.vault.rename.bind(s.vault); let first = true;
  s.vault.rename = async (...args) => {
    await rename(...args);
    if (first && args[1].startsWith('.integra/layout/')) { first = false; reached(); await held; }
  };
  t.after(() => release());
  s.docs.update(id, { path: 'Moved.pdf' }, 'peer'); const moving = reconcile(s.bridge); await staged;
  let finished = false; const reading = s.bridge.readBlob(id).then(bytes => { finished = true; return bytes; });
  await new Promise(setImmediate); assert.equal(finished, false);
  release(); await moving; assert.equal((await reading).toString(), '%PDF-retained');
});
