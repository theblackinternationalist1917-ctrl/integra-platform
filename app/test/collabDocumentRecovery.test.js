'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const Y = require('yjs');
const { room, connect, until } = require('./collabRoom');
const { SharedVault } = require('../src/main/collab/shared');
const { hashOf } = require('../src/main/collab/store');
const { documentState, EMPTY } = require('../src/main/collab/documentState');

test('offline deletion-only edits converge after reconnect, including unloaded documents', async t => {
  const r = await room(t), a = await r.member('alice', { 'Note.md': 'abcdef' }), b = await r.member('bob');
  let link = connect(a, b);
  await until(async () => await b.read('Note.md') === 'abcdef');
  await until(() => link.pa.policy.ready && link.pb.policy.ready);
  const id = a.docs.live()[0][0], left = await a.docs.text(id), right = await b.docs.text(id);
  link.close();
  left.getText('body').delete(0, 2); right.getText('body').delete(4, 2);
  await Promise.all([a.runtime.work(() => {}), b.runtime.work(() => {})]);
  await Promise.all([a.store.load(id), b.store.load(id)]);
  a.docs.unloadIdle(Infinity); b.docs.unloadIdle(Infinity);
  link = connect(a, b);
  await until(async () => await a.read('Note.md') === 'cd' && await b.read('Note.md') === 'cd');
  assert.equal((await a.docs.text(id)).getText('body').toString(), 'cd');
});

test('new deletion-aware summaries force catch-up from an older vector-only peer', async t => {
  const r = await room(t), a = await r.member('alice', { 'Note.md': 'keep remove' }), b = await r.member('bob');
  let link = connect(a, b); await until(async () => await b.read('Note.md') === 'keep remove');
  await until(() => link.pa.policy.ready && link.pb.policy.ready);
  const id = a.docs.live()[0][0]; link.close();
  (await a.docs.text(id)).getText('body').delete(5, 6); await a.runtime.work(() => {});
  const digest = b.digest.bind(b);
  b.digest = () => {
    const out = digest();
    for (const [key] of b.docs.texts) out[key] = hashOf(Y.encodeStateVector(b.docs.ready(key)));
    out.index = hashOf(Y.encodeStateVector(b.docs.index)); return out;
  };
  connect(a, b); await until(async () => await b.read('Note.md') === 'keep ');
});

test('a verified baseline restoration clears lost history and keeps the prior disk agreement', async t => {
  const r = await room(t), first = await r.member('creator', { 'Note.md': 'checkpoint text' });
  const id = first.docs.live()[0][0], dataDir = first.dataDir;
  const options = { id: first.id, root: first.root, dataDir, key: first.key, epoch: first.epoch,
    device: first.device, credential: first.credential, adminPublicKey: first.adminPublicKey,
    adminSecretKey: first.adminSecretKey, trash: first.trash, sweepMs: 700 };
  const log = path.join(first.store.docsDir, `${id}.ylog`);
  await first.close(); await fs.rm(log);
  const next = await new SharedVault(options).open(); r.members.push(next); next.on('problem', () => {});
  assert.equal(next.store.lost.has(id), false);
  assert.equal(documentState(await next.docs.text(id)), next.digest()[id]);
  await fs.writeFile(path.join(next.root, 'Note.md'), 'edited after restart');
  await next.bridge.ensure('Note.md');
  assert.equal((await next.docs.text(id)).getText('body').toString(), 'edited after restart');
});

test('unresolved loss stays advertised as missing until a complete authenticated snapshot arrives', async t => {
  const r = await room(t), a = await r.member('alice', { 'Note.md': 'unchanged' }), b = await r.member('bob');
  let link = connect(a, b); await until(async () => await b.read('Note.md') === 'unchanged');
  await until(() => link.pa.policy.ready && link.pb.policy.ready);
  const id = a.docs.live()[0][0]; link.close();
  // Model uncertain reconstruction: even identical visible text cannot prove the missing history.
  b.store.lost.add(id); b.store.expected.set(id, 'unknown'); b.store.noteState(id, await b.docs.text(id));
  assert.equal(b.digest()[id], EMPTY);
  connect(a, b); await until(() => !b.store.lost.has(id));
  assert.equal(b.digest()[id], a.digest()[id]);
});

async function savePending(t) {
  const r = await room(t), first = await r.member('creator', { 'Note.md': 'initial' });
  const id = first.docs.live()[0][0], doc = await first.docs.text(id), editor = new Y.Doc();
  Y.applyUpdate(editor, Y.encodeStateAsUpdate(doc)); editor.getText('body').insert(7, ' unsent');
  const { registerRecoveryIpc } = require('../src/main/collabRecoveryIpc'); let recover;
  const remember = registerRecoveryIpc({ ipcMain: { handle: (_name, fn) => { recover = fn; } }, service: { live: () => first }, maxBytes: 8 * 1024 * 1024 });
  const opened = { id: first.id, docId: id, requestId: 1, policyHash: first.permissions.hash, path: 'Note.md', writable: true };
  remember(opened);
  await recover(null, id, editor.getText('body').toString(), 1, opened.policyHash, Y.encodeStateAsUpdate(editor)); editor.destroy();
  const dir = path.join(first.dataDir, first.id, 'rejected-edits');
  assert.ok((await fs.readdir(dir)).some(name => name.endsWith('.pending.json')));
  const options = { id: first.id, root: first.root, dataDir: first.dataDir, key: first.key, epoch: first.epoch,
    device: first.device, credential: first.credential, adminPublicKey: first.adminPublicKey,
    adminSecretKey: first.adminSecretKey, trash: first.trash, sweepMs: 700 };
  return { r, first, id, options, dir };
}

test('a durable unaccepted editor outbox replays after restart without the old renderer', async t => {
  const { r, first, id, options, dir } = await savePending(t);
  await first.close(); const next = await new SharedVault(options).open(); r.members.push(next);
  assert.equal((await next.docs.text(id)).getText('body').toString(), 'initial unsent');
  assert.ok(!(await fs.readdir(dir)).some(name => name.endsWith('.pending.json')));
  assert.equal(next.runtime.evidence.records(id).length > 0, true);
});

test('a draft from a superseded policy stays recoverable and never crosses the permission cut', async t => {
  const { r, first, id, options, dir } = await savePending(t);
  await first.changePermissions({ locked: true });
  await first.close(); const next = await new SharedVault(options).open(); r.members.push(next);
  assert.equal((await next.docs.text(id)).getText('body').toString(), 'initial');
  const names = await fs.readdir(dir);
  assert.ok(names.some(name => name.endsWith('.pending.json')));
  const content = names.find(name => name.endsWith('.content'));
  assert.equal(await fs.readFile(path.join(dir, content), 'utf8'), 'initial unsent');
});

test('a damaged pending draft is retained for recovery without preventing the vault from opening', async t => {
  const { r, first, options, dir } = await savePending(t);
  await first.close();
  const pending = (await fs.readdir(dir)).find(name => name.endsWith('.pending.json'));
  await fs.writeFile(path.join(dir, pending), 'damaged', { mode: 0o600 });
  const next = await new SharedVault(options).open(); r.members.push(next);
  assert.equal(next.permissions.ready, true);
  assert.match(next.recoveryProblem, /needs recovery/);
  assert.ok((await fs.readdir(dir)).includes(pending));
});

test('malformed editor updates never enter the durable signed journal', async t => {
  const r = await room(t), a = await r.member('creator', { 'Note.md': 'safe' }), id = a.docs.live()[0][0];
  const before = a.runtime.evidence.records(id).length;
  await assert.rejects(a.applyLocal(id, new Uint8Array([255]), 'renderer'));
  assert.equal(a.runtime.evidence.records(id).length, before);
  assert.equal((await a.docs.text(id)).getText('body').toString(), 'safe');
});

test('unresolved missing history remains missing across repeated restarts', async t => {
  const os = require('node:os'), { DocStore } = require('../src/main/collab/store'), { VaultDocs } = require('../src/main/collab/docs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-persistent-loss-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const open = async () => {
    const store = await new DocStore(dir).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    return { store, docs };
  };
  let s = await open(); const id = s.docs.add('Note.md', 'text');
  const original = await s.docs.text(id); original.getText('body').insert(0, 'must survive');
  const snapshot = Y.encodeStateAsUpdate(original); await s.docs.close();
  await fs.rm(path.join(dir, 'docs', `${id}.ylog`));
  for (let n = 0; n < 2; n++) {
    s = await open(); await s.docs.text(id);
    assert.equal(s.store.lost.has(id), true); assert.equal(s.store.digest()[id], EMPTY);
    await s.docs.close();
  }
  s = await open(); const recovered = await s.docs.text(id);
  Y.applyUpdate(recovered, snapshot, { remote: true });
  assert.equal(s.store.lost.has(id), false); assert.equal(recovered.getText('body').toString(), 'must survive');
  await s.docs.close();
});

test('old vector-only manifests are upgraded before unloaded notes are advertised', async t => {
  const os = require('node:os'), { DocStore } = require('../src/main/collab/store'), { VaultDocs } = require('../src/main/collab/docs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-summary-upgrade-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new DocStore(dir).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
  const id = docs.add('Note.md', 'text'), note = await docs.text(id); note.getText('body').insert(0, 'abc'); note.getText('body').delete(1, 1);
  const expected = documentState(note), legacy = hashOf(Y.encodeStateVector(note)); await docs.close();
  const manifest = JSON.parse(await fs.readFile(store.manifestFile, 'utf8')); manifest.docs[id] = legacy;
  await fs.writeFile(store.manifestFile, JSON.stringify(manifest), { mode: 0o600 });
  const upgraded = await new DocStore(dir).open();
  assert.equal(upgraded.digest()[id], expected); assert.equal(upgraded.lost.has(id), false);
  await upgraded.close();
});

test('replayed delta receipts cannot release a note whose complete history is uncertain', async t => {
  const { replayEvidence } = require('../src/main/collab/replayEvidence');
  const r = await room(t), a = await r.member('creator', { 'Note.md': 'present fragment' });
  const id = a.docs.live()[0][0], fragment = new Y.Doc();
  fragment.getText('body').insert(0, 'independent fragment');
  const payload = Y.encodeStateAsUpdate(fragment), header = a.runtime.sign(id, payload); fragment.destroy();
  a.store.lost.add(id); a.store.expected.set(id, 'unknown');
  const evidence = { docs: new Map([[id, []]]), records: key => key === id ? [{ header, payload }] : [] };
  await replayEvidence(a, a.docs, evidence, () => {});
  assert.equal(a.store.lost.has(id), true);
  assert.equal(a.digest()[id], EMPTY);
});

test('replaying index receipts validates the adopted index once, not once per receipt', async t => {
  // The spy has to be in place before replayEvidence captures validateIndex at require time.
  const permsPath = require.resolve('../src/main/collab/indexPermissions.js');
  const perms = require(permsPath), original = perms.validateIndex, calls = [];
  perms.validateIndex = (shared, update, options = {}) => { calls.push(options); return original(shared, update, options); };
  t.after(() => { perms.validateIndex = original; });
  delete require.cache[require.resolve('../src/main/collab/replayEvidence.js')];
  const { replayEvidence } = require('../src/main/collab/replayEvidence');

  const r = await room(t), a = await r.member('creator', { 'Note.md': 'text' });
  const index = a.docs.index, evidence = [];
  for (let i = 0; i < 40; i += 1) {
    const before = Y.encodeStateVector(index);
    index.transact(() => index.getMap('folders').set(`Folder ${i}`, { at: Date.now() }));
    const payload = Y.encodeStateAsUpdate(index, before);
    evidence.push({ header: a.runtime.sign('index', payload), payload });
  }
  const fake = { docs: new Map([['index', evidence]]), records: (id) => (id === 'index' ? evidence : []) };
  await replayEvidence(a, a.docs, fake, () => {});
  // Re-encoding the whole index per receipt is what froze the window: 40 receipts are one check.
  assert.equal(calls.length, 1, 'the index is validated once for the whole replay');
  assert.equal(calls[0].historical, true, 'past receipts are not re-judged against today’s roster');
  for (let i = 0; i < 40; i += 1) assert.equal(a.docs.index.getMap('folders').has(`Folder ${i}`), true);
});
