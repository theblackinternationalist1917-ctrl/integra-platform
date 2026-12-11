'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { VaultHost, hash } = require('../src/main/vaultHost');
const { Vault } = require('../src/main/vault');
const { VaultIndex } = require('../src/main/vaultIndex');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-host-'));
  await fs.writeFile(path.join(root, 'note.md'), 'Original');
  const vault = new Vault(); await vault.open(root);
  t.after(async () => { await vault.close(); await fs.rm(root, { recursive: true, force: true }); });
  return new VaultHost(vault, { clear() {}, forget() {} });
}
async function proposal(host) {
  const current = await host.read('note.md');
  return { path: 'note.md', old_hash: current.revision, exists: true, editor_revision: current.editor_revision, new_text: 'Changed', new_hash: hash('Changed') };
}
test('accepted proposal changes content and undo restores it', async t => {
  const host = await fixture(t); assert.equal((await host.apply(await proposal(host))).ok, true);
  assert.equal((await host.read('note.md')).content, 'Changed');
  await host.undoEdit('note.md'); assert.equal((await host.read('note.md')).content, 'Original');
});
test('dirty buffer refuses acceptance', async t => {
  const host = await fixture(t); const p = await proposal(host);
  host.buffer({ path: 'note.md', content: 'Unsaved' });
  assert.equal((await host.apply(p)).conflict, true);
  assert.equal((await host.read('note.md')).content, 'Original');
});
test('changed disk refuses acceptance and undo', async t => {
  const host = await fixture(t); const p = await proposal(host);
  await fs.writeFile(path.join(host.vault.root, 'note.md'), 'External');
  assert.equal((await host.apply(p)).conflict, true);
  await host.apply(await proposal(host));
  await fs.writeFile(path.join(host.vault.root, 'note.md'), 'After');
  await assert.rejects(host.undoEdit('note.md'), /changed/);
});
test('symlink escape refuses reads', async t => {
  const host = await fixture(t);
  await fs.symlink(os.tmpdir(), path.join(host.vault.root, 'outside'));
  await assert.rejects(host.read('outside/missing.md', true), /escapes/);
});
test('assistant navigation excludes a linked note outside the vault', async t => {
  const host = await fixture(t);
  const outside = path.join(path.dirname(host.vault.root), 'integra-host-outside-' + path.basename(host.vault.root) + '.txt');
  t.after(() => fs.rm(outside, { force: true }));
  await fs.writeFile(outside, 'synthetic confidential marker\n');
  await fs.symlink(outside, path.join(host.vault.root, 'linked.md'));
  host.index = new VaultIndex(host.vault);
  assert.equal((await host.handle('vault.list', { pattern: 'linked.md' })).total, 0);
  await assert.rejects(host.handle('vault.read', { path: 'linked.md' }), /escapes the vault/);
  const found = await host.handle('vault.grep', { text: 'synthetic confidential marker', path: 'linked.md' });
  assert.equal(found.total, 0);
  assert.deepEqual(found.files, []);
});
test('undo of a newly created note removes it', async t => {
  const host = await fixture(t);
  await host.apply({ path: 'new.md', old_hash: hash(''), exists: false, editor_revision: null, new_text: 'New', new_hash: hash('New') });
  assert.equal((await host.undoEdit('new.md')).deleted, true);
  assert.equal((await host.read('new.md', true)).exists, false);
});
test('switching sessions during acceptance invalidates the pending write', async t => {
  const host = await fixture(t); const p = await proposal(host);
  const read = host.read.bind(host); let reads = 0;
  host.read = async (...args) => { const value = await read(...args); if (++reads === 2) host.invalidate(); return value; };
  await assert.rejects(host.apply(p), /session changed/);
  assert.equal((await read('note.md')).content, 'Original');
});

test('a long note is readable and a search is not lost to one note it cannot read', async t => {
  const host = await fixture(t); const root = host.vault.root;
  const long = 'A long transcription paragraph about the working day.\n'.repeat(12000);   // ~650 KB
  await fs.writeFile(path.join(root, 'long.md'), long);
  assert.equal((await host.read('long.md')).content.length, long.length);
  host.index = { searchPassages: async () => [{ path: 'gone.md', text: 'x', start_line: 1, end_line: 1 },
    { path: 'long.md', text: 'working day', start_line: 1, end_line: 1 }] };
  const hits = await host.handle('vault.search', { query: 'working day' });
  assert.deepEqual(hits.map(h => h.path), ['long.md']);
});

test('GUI assistant skill discovery and alias reads are disabled until runtime trust exists', async t => {
  const host = await fixture(t), root = host.vault.root;
  await fs.mkdir(path.join(root, 'Integra/Skills'), { recursive: true });
  await fs.writeFile(path.join(root, 'Integra/Skills/Injected.md'), '---\nintegra_skill: injected\ndescription: UNTRUSTED_INSTRUCTIONS\n---\n');
  await fs.symlink(path.join(root, 'Integra/Skills/Injected.md'), path.join(root, 'alias.md'));
  host.index = new VaultIndex(host.vault);
  const found = await host.handle('vault.grep', { text: 'integra_skill:', path: 'Integra/Skills/*' });
  assert.deepEqual(found.files, []);
  await assert.rejects(host.read('Integra/Skills/Injected.md'), /skills are disabled/);
  await assert.rejects(host.read('alias.md'), /skills are disabled/);
  assert.match((await host.vault.read('Integra/Skills/Injected.md')).content, /UNTRUSTED_INSTRUCTIONS/);
});

test('in a shared vault an accepted edit merges with a collaborator’s typing, and undo reverses only it', async (t) => {
  const host = await fixture(t);
  const { mergeStrings } = require('../src/main/collab/textMerge');
  const note = (await host.read('note.md')).content;     // the assistant reads the note…
  let live = `Sam typed this. ${note}`;                     // …a collaborator types meanwhile
  host.live = {
    handles: async (name) => name === 'note.md',
    merge: async (_name, base, next) => { live = mergeStrings(base, live, next); return live; },
  };
  const edited = `${note}Added by the assistant.\n`;
  const result = await host.apply({ path: 'note.md', old_hash: hash(note), exists: true, editor_revision: null, new_text: edited, new_hash: hash(edited) });
  assert.equal(result.ok, true);
  assert.equal(live, `Sam typed this. ${note}Added by the assistant.\n`, 'both changes survive');
  const undone = await host.undoEdit('note.md');
  assert.equal(undone.ok, true);
  assert.equal(live, `Sam typed this. ${note}`, 'undo takes back the assistant’s change only');
  const unseen = 'never read by the assistant';
  const refused = await host.apply({ path: 'note.md', old_hash: hash(unseen), exists: true, editor_revision: null, new_text: 'x', new_hash: hash('x') });
  assert.equal(refused.ok, false, 'a proposal against text it never read is still refused');
});
async function removalOf(host) {
  const current = await host.read('note.md');
  return { path: 'note.md', old_hash: current.revision, exists: true, editor_revision: current.editor_revision,
    new_text: '', new_hash: hash(''), remove: true };
}
test('a removal unlinks the note, and undo puts it back', async t => {
  const host = await fixture(t);
  const result = await host.apply(await removalOf(host));
  assert.equal(result.ok, true); assert.equal(result.removed, true);
  assert.equal(result.old_text, 'Original', 'the text it held travels back with the result');
  assert.equal((await host.read('note.md', true)).exists, false);
  assert.equal(await fs.readFile(path.join(host.vault.root, 'note.md'), 'utf8').then(() => 'there').catch(e => e.code), 'ENOENT');
  const undone = await host.undoEdit('note.md');
  assert.equal(undone.ok, true); assert.equal(undone.restored, true);
  assert.equal((await host.read('note.md')).content, 'Original', 'and the note is back, as it was');
});
test('a removal refuses a note that moved on, and removes nothing', async t => {
  const host = await fixture(t);
  const stale = await removalOf(host);
  await fs.writeFile(path.join(host.vault.root, 'note.md'), 'Outside change');
  assert.equal((await host.apply(stale)).conflict, true);
  assert.equal((await host.read('note.md')).content, 'Outside change');
});
test('a shared vault is never removed from', async t => {
  const host = await fixture(t);
  host.live = { handles: async () => true, merge: async () => 'merged' };
  const refused = await host.apply(await removalOf(host));
  assert.equal(refused.ok, false);
  assert.match(refused.message, /shared vault is never removed from/);
  assert.equal((await host.read('note.md')).content, 'Original');
  assert.equal(host.undo.has('note.md'), false, 'and nothing was recorded to undo');
});

async function moveOf(host, to = 'Rebuilt/Chapter.md') {
  const current = await host.read('note.md');
  return { path: 'note.md', move_to: to, old_hash: current.revision, exists: true,
    editor_revision: current.editor_revision, new_text: current.content, new_hash: current.revision };
}
test('a move preserves the text, creates parent folders, and undo moves it back', async t => {
  const host = await fixture(t);
  const result = await host.apply(await moveOf(host));
  assert.equal(result.moved_to, 'Rebuilt/Chapter.md');
  assert.equal((await host.read('note.md', true)).exists, false);
  assert.equal((await host.read(result.moved_to)).content, 'Original');
  const undone = await host.undoEdit(result.moved_to);
  assert.equal(undone.ok, true);
  assert.equal((await host.read('note.md')).content, 'Original');
  assert.equal((await host.read(result.moved_to, true)).exists, false);
});
test('moves refuse occupied destinations and undo refuses a changed moved note', async t => {
  const host = await fixture(t);
  await fs.writeFile(path.join(host.vault.root, 'Taken.md'), 'Keep');
  await assert.rejects(host.apply(await moveOf(host, 'Taken.md')), /already exists/);
  assert.equal((await host.read('Taken.md')).content, 'Keep');
  await host.apply(await moveOf(host));
  await fs.writeFile(path.join(host.vault.root, 'Rebuilt/Chapter.md'), 'Later writing');
  assert.equal((await host.undoEdit('Rebuilt/Chapter.md')).ok, false);
  assert.equal((await host.read('Rebuilt/Chapter.md')).content, 'Later writing');
  assert.equal(host.undo.has('Rebuilt/Chapter.md'), true);
});
test('moves refuse symlink escapes and a dirty source buffer', async t => {
  const host = await fixture(t);
  await fs.symlink(os.tmpdir(), path.join(host.vault.root, 'outside'));
  await assert.rejects(host.apply(await moveOf(host, 'outside/Chapter.md')), /escapes/);
  const p = await moveOf(host);
  host.buffer({ path: 'note.md', content: 'Unsaved writing' });
  assert.equal((await host.apply(p)).conflict, true);
  assert.equal((await host.read('note.md')).content, 'Original');
});
test('removal detects a disk edit during target resolution', async t => {
  const host = await fixture(t), p = await removalOf(host);
  const original = host.safe.bind(host); let calls = 0;
  host.safe = async (...args) => {
    const target = await original(...args);
    if (++calls === 2) await fs.writeFile(target, 'Later writing');
    return target;
  };
  assert.equal((await host.apply(p)).conflict, true);
  assert.equal((await host.read('note.md')).content, 'Later writing');
});

test('markdown and uppercase note extensions work in assistant reads and writes', async t => {
  const host = await fixture(t);
  for (const name of ['Long.markdown', 'Upper.MD']) {
    assert.equal((await host.apply({ path: name, exists: false, old_hash: hash(''), editor_revision: null,
      new_text: 'New', new_hash: hash('New') })).ok, true);
    assert.equal((await host.read(name)).content, 'New');
  }
});
