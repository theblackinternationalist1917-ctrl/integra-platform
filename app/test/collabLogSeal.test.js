'use strict';
/*
 * Note logs at rest (collab/logSeal.js, store.js): with the Everyone scope on, new records are sealed on disk, older plain
 * ones are rewritten sealed when the note loads, the index log stays readable, and a log whose key is not held is left
 * alone and refuses to load rather than reading as empty.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const sodium = require('sodium-native');
const { DocStore } = require('../src/main/collab/store');
const { logSealer } = require('../src/main/collab/logSeal');
const areas = require('../src/main/collab/areas');

const NOTE = 'cd'.repeat(16);
const keyBytes = Buffer.alloc(32); sodium.randombytes_buf(keyBytes);
const everyone = areas.nextEveryone({}).everyone;

function sealerWith({ held = true, locked = false } = {}) {
  return logSealer({ permissions: () => ({ everyone }), locked: () => locked, pathSeal: () => ({ keyFor: (id, epoch) => (held && id === areas.EVERYONE_ID && epoch === 0 ? keyBytes : null) }) });
}
const docWith = (text) => { const d = new Y.Doc(); d.getText('body').insert(0, text); return d; };
const logOf = (dir, id) => fs.readFile(path.join(dir, 'docs', `${id}.ylog`));

test('records written while the scope is on are sealed; a plain log is rewritten sealed when it loads', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // An older log: plain.
  let store = await new DocStore(dir).open();
  const first = docWith('before the scope');
  await store.append(NOTE, Y.encodeStateAsUpdate(first), first);
  await store.close();
  assert.ok((await logOf(dir, NOTE)).includes('before the scope'));

  // The scope arrives: loading the note migrates its log, and new edits are appended sealed.
  store = await new DocStore(dir).open();
  store.sealer = sealerWith();
  const doc = new Y.Doc();
  await store.hydrate(NOTE, doc);
  assert.equal(doc.getText('body').toString(), 'before the scope');
  const edit = new Y.Doc(); Y.applyUpdate(edit, Y.encodeStateAsUpdate(doc));
  let delta; edit.on('update', (u) => { delta = u; }); edit.getText('body').insert(0, 'secret: ');
  await store.append(NOTE, delta, edit);
  await store.close();
  const raw = await logOf(dir, NOTE);
  assert.ok(!raw.includes('before the scope') && !raw.includes('secret'), 'no words on disk');

  // Reads back with the key; refuses without it, leaving the file as it is.
  store = await new DocStore(dir).open(); store.sealer = sealerWith();
  const again = new Y.Doc(); await store.hydrate(NOTE, again);
  assert.equal(again.getText('body').toString(), 'secret: before the scope');
  await store.close();
  store = await new DocStore(dir).open(); store.sealer = sealerWith({ held: false });
  await assert.rejects(store.hydrate(NOTE, new Y.Doc()), /cannot be opened/);
  store.sealer = sealerWith({ locked: true });
  await assert.rejects(store.hydrate(NOTE, new Y.Doc()), /cannot be opened/);
  await store.close();
  assert.deepEqual(await logOf(dir, NOTE), raw, 'left untouched');
  // A store with no sealer at all (an older path) does not read it as empty either.
  store = await new DocStore(dir).open();
  await assert.rejects(store.hydrate(NOTE, new Y.Doc()), /cannot be opened/);
  await store.close();
});

test('the index log is never sealed, and a torn sealed record is dropped like a plain one', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new DocStore(dir).open(); store.sealer = sealerWith();
  const idx = docWith('roles and wraps');
  await store.append('index', Y.encodeStateAsUpdate(idx), idx);
  const note = docWith('one'); await store.append(NOTE, Y.encodeStateAsUpdate(note), note);
  await store.close();
  assert.ok((await logOf(dir, 'index')).includes('roles and wraps'));
  const file = path.join(dir, 'docs', `${NOTE}.ylog`);
  await fs.appendFile(file, Buffer.from([0x80, 0, 0, 200, 1, 2, 3])); // a crash mid-append
  const reopened = await new DocStore(dir).open(); reopened.sealer = sealerWith();
  const doc = new Y.Doc(); await reopened.hydrate(NOTE, doc);
  assert.equal(doc.getText('body').toString(), 'one');
  await reopened.close();
});

test('a kept edit is sealed on disk once the vault seals, lists and reads back with the key, and is hidden (not lost) without it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { writeRecovery } = require('../src/main/collab/recoveryWrite');
  const setAside = require('../src/main/collab/setAside');
  const supersede = require('../src/main/collab/supersede');
  const shared = { dataDir: dir, id: 'v1', store: { sealer: sealerWith() }, supersedes: new Map() };
  const note = (supersede.note = () => {}); void note;
  const id = await writeRecovery(shared, 'Plans/Secret.md', Buffer.from('words I typed'), 'Kept');
  const base = path.join(dir, 'v1', 'rejected-edits');
  assert.ok(!(await fs.readFile(path.join(base, `${id}.content`))).includes('words I typed'));
  assert.ok(!(await fs.readFile(path.join(base, `${id}.json`), 'utf8')).includes('Secret'), 'the name is sealed too');
  assert.equal((await setAside.list(shared)).setAside[0].path, 'Plans/Secret.md');
  assert.equal((await setAside.read(shared, id)).bytes.toString(), 'words I typed');
  shared.store.sealer = sealerWith({ locked: true });
  assert.equal((await setAside.list(shared)).setAside.length, 0);
  await assert.rejects(setAside.read(shared, id), /not on this computer/);
  assert.ok((await fs.readFile(path.join(base, `${id}.content`))).length > 0, 'still on disk');
});

test('the manifest keeps the names of synced files sealed, opens them with the key, and writes them back untouched without it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manifest.json');
  let store = await new DocStore(dir).open(); store.sealer = sealerWith();
  store.setSynced(NOTE, { path: 'Secret plans/Budget.md', hash: 'h' });
  store.manifest.folders = { 'Secret plans': true };
  await store.close();
  const raw = await fs.readFile(file, 'utf8');
  assert.ok(!raw.includes('Budget') && !raw.includes('Secret plans'), 'no names on disk');
  assert.ok(JSON.parse(raw).docs && JSON.parse(raw).sealed);

  store = await new DocStore(dir).open(); store.sealer = sealerWith();
  assert.equal(store.synced(NOTE).path, 'Secret plans/Budget.md');
  assert.deepEqual(store.manifest.folders, { 'Secret plans': true });
  await store.close();

  // Locked (or key not held): nothing readable, and a write for another reason keeps the sealed names as they were.
  store = await new DocStore(dir).open(); store.sealer = sealerWith({ locked: true });
  assert.equal(store.synced(NOTE), null);
  await store.flush(); await store.close();
  store = await new DocStore(dir).open(); store.sealer = sealerWith();
  assert.equal(store.synced(NOTE).path, 'Secret plans/Budget.md', 'still there after a locked write');
  await store.close();

  // A plain manifest from before the scope is rewritten sealed at the next write.
  const plainDir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(plainDir, { recursive: true, force: true }));
  let old = await new DocStore(plainDir).open();
  old.setSynced(NOTE, { path: 'Old/Name.md', hash: 'h' }); await old.close();
  assert.ok((await fs.readFile(path.join(plainDir, 'manifest.json'), 'utf8')).includes('Old/Name.md'));
  old = await new DocStore(plainDir).open(); old.sealer = sealerWith(); await old.flush(); await old.close();
  assert.ok(!(await fs.readFile(path.join(plainDir, 'manifest.json'), 'utf8')).includes('Old/Name.md'));
});

test('a pending editor draft is sealed on disk once the vault seals, and a locked computer leaves it alone', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-logseal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { saveDraft } = require('../src/main/collab/localDrafts');
  const store = await new DocStore(dir).open(); store.sealer = sealerWith();
  const shared = { dataDir: dir, id: 'v1', store };
  const recoveryId = '12345678-1234-1234-1234-123456789abc';
  await saveDraft({ shared, recoveryId }, { path: 'Private/Plan.md', text: 'the unsent words', header: {}, payload: '' });
  const raw = await fs.readFile(path.join(dir, 'v1', 'rejected-edits', `${recoveryId}.pending.json`), 'utf8');
  assert.ok(!raw.includes('unsent') && !raw.includes('Private/Plan'));
  assert.equal(store.sealer.openValue(`draft:${recoveryId}`, JSON.parse(raw)).text, 'the unsent words');
  assert.equal(sealerWith({ locked: true }).openValue(`draft:${recoveryId}`, JSON.parse(raw)), null);
  await store.close();
});
