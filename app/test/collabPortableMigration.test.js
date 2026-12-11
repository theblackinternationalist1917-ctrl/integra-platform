'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const Y = require('yjs');
const { PortableTestVault } = require('./portableFs');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');
const { cleanPath, portablePath, portableFolder, legacyPath } = require('../src/main/collab/paths');
const { room, connect, until } = require('./collabRoom');
const { SharedVault } = require('../src/main/collab/shared');
const keys = require('../src/main/collab/keys');
const reconcile = s => s.bridge.queue(() => s.bridge.reconcile());
async function environment(t, seed = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-portable-')), root = path.join(dir, 'vault'), data = path.join(dir, 'data'), labels = new Map(), sessions = [];
  await fs.mkdir(root);
  const open = async () => {
    const vault = new PortableTestVault({ labels }); await vault.open(root);
    const store = await new DocStore(data).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open(), errors = [];
    const bridge = new Bridge({ vault, store, docs, trash: abs => fs.rm(abs), onError: e => errors.push(e), sweepMs: 100000 });
    await bridge.start(); clearInterval(bridge.sweepTimer);
    let closed = false;
    const s = { vault, store, docs, bridge, errors, close: async () => { if (closed) return; closed = true; await bridge.stop({ flush: false }); await docs.close(); await vault.close(); } };
    sessions.push(s); return s;
  };
  const initial = new PortableTestVault({ labels }); await initial.open(root);
  for (const [name, body] of Object.entries(seed)) await initial.put(name, body); await initial.close();
  t.after(async () => { for (const s of sessions) await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { open, root, data, labels };
}
test('new portable names bound UTF-8 bytes, preserve extensions, and retain old names for migration', () => {
  const raw = `${'漢'.repeat(100)}.md`, safe = portablePath(raw);
  assert.equal(cleanPath(raw), null); assert.equal(legacyPath(raw), raw);
  assert.ok(cleanPath(safe)); assert.ok(Buffer.byteLength(safe) <= 255); assert.ok(safe.endsWith('.md'));
  for (const label of ['CON.md', 'What?.pdf', 'Folder./NUL.md']) assert.ok(cleanPath(portablePath(label)));
  assert.ok(portableFolder('漢'.repeat(100)).length > 0);
});
test('case and normalization collisions retain every source, identity and byte across restart', async t => {
  const seed = { 'Notes/A.md': 'upper', 'Notes/a.md': 'lower', 'Notes/Café.md': 'composed', 'Notes/Cafe\u0301.md': 'decomposed' };
  const env = await environment(t, seed); let s = await env.open(); await reconcile(s);
  assert.equal(s.docs.live().length, 4);
  const ids = s.docs.live().map(([id]) => id), contents = [];
  for (const [id, rel] of s.docs.layout()) { contents.push(await s.vault.get(rel)); assert.equal((await s.docs.text(id)).getText('body').toString(), await s.vault.get(rel)); }
  assert.deepEqual(contents.sort(), Object.values(seed).sort());
  await s.close(); s = await env.open(); await reconcile(s);
  assert.deepEqual(s.docs.live().map(([id]) => id).sort(), ids.sort()); assert.equal(s.bridge.materializationProblems.size, 0);
});
test('local and remote case-only renames keep the original identity on a case-sensitive filesystem', async t => {
  const env = await environment(t, { 'Note.md': 'body' }), s = await env.open(), id = s.docs.live()[0][0];
  s.docs.update(id, { path: 'note.md' }, 'peer'); await reconcile(s);
  assert.equal(await s.vault.get('Note.md'), null); assert.equal(await s.vault.get('note.md'), 'body');
  await s.vault.rename('note.md', 'NOTE.md'); await reconcile(s);
  assert.equal(s.docs.layout().get(id), 'NOTE.md'); assert.equal(s.docs.live().length, 1);
});
test('long names and directory aliases migrate without losing distinct leaves', async t => {
  const raw = `${'漢'.repeat(100)}.md`, folder = '漢'.repeat(100);
  const env = await environment(t, { [raw]: 'long note', [`${folder}/Child.md`]: 'long folder child', 'notes/A.md': 'lower folder', 'Notes/B.md': 'upper folder' });
  const s = await env.open(); await reconcile(s); await reconcile(s);
  assert.equal(s.docs.live().length, 4);
  for (const [id, rel] of s.docs.layout()) { assert.ok(cleanPath(rel)); assert.equal(await s.vault.get(rel), (await s.docs.text(id)).getText('body').toString()); }
  assert.ok(s.docs.live().some(([, e]) => e.originalPath === raw));
  assert.equal(s.bridge.materializationProblems.size, 0);
});

test('case-only directory changes use the requested spelling on the native filesystem', async t => {
  const { Vault } = require('../src/main/vault');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-native-case-')), root = path.join(dir, 'vault');
  await fs.mkdir(path.join(root, 'notes'), { recursive: true }); await fs.writeFile(path.join(root, 'notes', 'Note.md'), 'native body');
  const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
  const store = await new DocStore(path.join(dir, 'data')).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
  const bridge = new Bridge({ vault, store, docs, trash: abs => fs.rm(abs), sweepMs: 100000 }); await bridge.start(); clearInterval(bridge.sweepTimer); vault.onExternalChange = null;
  t.after(async () => { await bridge.stop({ flush: false }); await docs.close(); await vault.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const id = docs.live()[0][0]; docs.update(id, { path: 'Notes/note.md' }, 'peer'); await reconcile({ bridge });
  assert.equal((await fs.readdir(root)).includes('Notes'), true); assert.equal((await fs.readdir(root)).includes('notes'), false);
  assert.equal(await fs.readFile(path.join(root, 'Notes/note.md'), 'utf8'), 'native body'); assert.equal(docs.live()[0][0], id);
});

test('a legacy signed checkpoint with an oversized Unicode name joins a byte-limited receiver without omitting its note', async t => {
  const r = await room(t), a = await r.member('creator', { 'Anchor.md': 'anchor' }), raw = `${'漢'.repeat(100)}.md`, id = 'cd'.repeat(16);
  const index = new Y.Doc();
  index.getMap('files').set(id, { path: raw, kind: 'text' });
  require('../src/main/collab/rosterPermissions').writeVerifiedRoster(a, index);
  const note = new Y.Doc(); note.getText('body').insert(0, 'legacy checkpoint body');
  const cut = { index: await a.runtime.checkpoints.put(Y.encodeStateAsUpdate(index)), docs: { [id]: await a.runtime.checkpoints.put(Y.encodeStateAsUpdate(note)) } };
  index.destroy(); note.destroy();
  await a.permissions.accept(a.permissions.make({ cut, locked: false, readOnly: [] })); await a.runtime.activate();
  const device = keys.newSigningPair(), root = path.join(r.base, 'byte-limited'); await fs.mkdir(root);
  let filesystem;
  const b = await new SharedVault({ id: r.id, root, dataDir: path.join(r.base, 'byte-data'), key: r.key, epoch: 0, device,
    credential: r.credentialFor(device), adminPublicKey: r.admin.publicKey, trash: abs => fs.rm(abs), sweepMs: 700,
    makeVault: () => { filesystem = new PortableTestVault({ byteLimit: true }); return filesystem; } }).open();
  r.members.push(b); const problems = []; b.on('problem', error => problems.push(error.message)); const link = connect(a, b);
  const disconnects = []; for (const peer of [link.pa, link.pb]) peer.on('close', reason => disconnects.push(reason));
  try { await until(async () => b.permissions.ready && await filesystem.get(b.docs.layout().get(id) || 'missing.md') === 'legacy checkpoint body'); }
  catch (error) { error.message += '\n' + JSON.stringify({ problems, disconnects, ready: b.permissions.ready,
    creator: [...a.docs.layout()], receiver: [...b.docs.layout()], files: await filesystem.tree(), materialization: [...(b.bridge?.materializationProblems || [])] }); throw error; }
  assert.ok(b.docs.entry(id)); assert.equal(b.docs.entry(id).path, raw);
  assert.ok(cleanPath(b.docs.layout().get(id))); assert.equal(b.bridge.materializationProblems.size, 0);
});

test('portable comparison retains distinct Unicode case variants through conflict names', async t => {
  const env = await environment(t, { 'σ.md': 'sigma', 'ς.md': 'final sigma', 'ß.md': 'sharp', 'SS.md': 'double' });
  const s = await env.open(); await reconcile(s);
  assert.equal(s.docs.live().length, 4); const content = [];
  for (const rel of s.docs.layout().values()) content.push(await s.vault.get(rel));
  assert.deepEqual(content.sort(), ['sigma', 'final sigma', 'sharp', 'double'].sort());
});

test('native binary writes and conflict copies fit maximum-length components', async t => {
  const { Vault } = require('../src/main/vault'), { writeBytes, conflictCopy } = require('../src/main/collab/folder');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-portable-bytes-')), vault = new Vault(); await vault.open(dir);
  t.after(async () => { await vault.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const pdf = `${'x'.repeat(251)}.pdf`, note = `${'x'.repeat(252)}.md`;
  await writeBytes(vault, pdf, Buffer.from('first')); await writeBytes(vault, pdf, Buffer.from('second'));
  assert.equal(await fs.readFile(path.join(dir, pdf), 'utf8'), 'second');
  await conflictCopy(vault, note, 'retained copy');
  const names = await fs.readdir(dir);
  assert.ok(names.every(n => Buffer.byteLength(n) <= 255)); assert.ok(names.some(n => n.endsWith('.md') && n.includes('conflicted copy')));
});

test('a staged native directory rename recovers before any child can be mistaken for a deletion', async t => {
  const { Vault } = require('../src/main/vault');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-directory-crash-')), root = path.join(dir, 'vault'), data = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'notes'), { recursive: true }); await fs.writeFile(path.join(root, 'notes/Note.md'), 'body');
  const same = await fs.stat(path.join(root, 'Notes')).catch(() => null);
  if (!same) { await fs.rm(dir, { recursive: true, force: true }); t.skip('This schedule requires a case-insensitive native filesystem'); return; }
  const sessions = [];
  const open = async () => {
    const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
    const store = await new DocStore(data).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    const bridge = new Bridge({ vault, store, docs, trash: abs => fs.rm(abs), sweepMs: 100000 }); await bridge.start(); clearInterval(bridge.sweepTimer); vault.onExternalChange = null;
    let closed = false; const s = { vault, store, docs, bridge, close: async () => { if (closed) return; closed = true; await bridge.stop({ flush: false }); await docs.close(); await vault.close(); } }; sessions.push(s); return s;
  };
  t.after(async () => { for (const s of sessions) await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  let s = await open(); const id = s.docs.live()[0][0], rename = s.vault.rename.bind(s.vault);
  s.vault.rename = async (...args) => { if (args[0].startsWith('.integra/layout-directories/') && args[1] === 'Notes') throw new Error('interrupted directory placement'); return rename(...args); };
  s.docs.update(id, { path: 'Notes/Note.md' }, 'peer'); await reconcile(s);
  assert.equal(s.bridge.materializationProblems.has(id), true); await s.close();
  s = await open(); await reconcile(s);
  assert.equal(s.docs.live().length, 1); assert.equal(s.docs.entry(id).deleted, false);
  assert.equal(await fs.readFile(path.join(root, 'Notes/Note.md'), 'utf8'), 'body'); assert.equal(s.bridge.materializationProblems.size, 0);
});

test('invalid version-2 metadata is rejected while legacy path identities remain readable', () => {
  const { validateCapacity } = require('../src/main/collab/indexPermissions');
  const docs = new VaultDocs({ store: null, vaultId: '' }), id = 'ab'.repeat(16), raw = `${'漢'.repeat(100)}.md`;
  try {
    docs.files.set(id, { path: raw, kind: 'text' }); assert.ok(docs.entry(id)); validateCapacity(docs);
    docs.files.set(id, { path: raw, kind: 'text', pathVersion: 2 }); assert.throws(() => validateCapacity(docs), /portable shared path/);
    docs.files.delete(id); docs.folders.set('漢'.repeat(100), { pathVersion: 2 });
    assert.throws(() => validateCapacity(docs), /portable shared folder/);
  } finally { docs.index.destroy(); }
});

test('local directory recasing updates explicit folder and child metadata in both directions', async t => {
  const env = await environment(t), s = await env.open();
  await fs.mkdir(s.vault.resolve('Notes')); await reconcile(s);
  await s.vault.put('Notes/A.md', 'child'); await reconcile(s); await reconcile(s);
  const id = s.docs.live()[0][0]; await s.vault.rename('Notes', 'notes'); await reconcile(s);
  assert.ok(s.docs.folders.has('notes')); assert.equal(s.docs.folders.has('Notes'), false);
  assert.equal(s.docs.layout().get(id), 'notes/A.md'); assert.equal(s.docs.live().length, 1);
  await s.vault.rename('notes', 'NOTES'); await reconcile(s);
  assert.ok(s.docs.folders.has('NOTES')); assert.equal(s.docs.layout().get(id), 'NOTES/A.md');
});

test('case-only changes that expand UTF-8 bytes still emit valid version-2 folder metadata', async t => {
  const old = 's'.repeat(130), next = 'ſ'.repeat(130), env = await environment(t), s = await env.open();
  await fs.mkdir(s.vault.resolve(old)); await reconcile(s);
  await s.vault.rename(old, next); await reconcile(s); await reconcile(s);
  for (const [rel, value] of s.docs.folders) { assert.equal(value.pathVersion, 2); assert.ok(require('../src/main/collab/paths').cleanFolder(rel)); }
});
