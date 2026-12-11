'use strict';
/*
 * The folder ↔ documents bridge on one Mac, no network: a shared vault's other members are
 * simulated by writing to the documents with a peer origin.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Vault } = require('../src/main/vault');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');
const { BLOB_MAX } = require('../src/main/collab/paths');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Generous: under a loaded machine the file watcher's events can take seconds.
async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(40);
  }
}

async function setup(t, seed = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-bridge-')));
  const root = path.join(base, 'vault'), data = path.join(base, 'data'), trashDir = path.join(base, 'trash');
  await fs.mkdir(root); await fs.mkdir(trashDir);
  for (const [rel, content] of Object.entries(seed)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), content);
  }
  const trashed = [];
  const trash = async (abs) => { await fs.rename(abs, path.join(trashDir, `${trashed.length}-${path.basename(abs)}`)); trashed.push(path.relative(root, abs)); };
  const env = { base, root, data, trashed, trash, sessions: [] };
  env.open = async () => {
    const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
    const store = await new DocStore(data).open();
    const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    const errors = [];
    const bridge = new Bridge({ docs, store, vault, trash, onError: (e) => errors.push(e), sweepMs: 700 });
    await bridge.start();
    const session = { vault, store, docs, bridge, errors };
    session.close = async () => { await bridge.stop(); await docs.close(); await vault.close(); };
    env.sessions.push(session);
    return session;
  };
  env.read = (rel) => fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
  t.after(async () => {
    for (const s of env.sessions) await s.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  });
  return env;
}

const idOf = (docs, rel) => docs.live().find(([, e]) => e.path === rel)?.[0];
const textOf = async (docs, rel) => (await docs.text(idOf(docs, rel))).getText('body').toString();

test('sharing a folder imports notes as documents and media as blobs, and nothing else', async (t) => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const env = await setup(t, { 'A.md': '# A\n', 'sub/B.txt': 'bee', 'media/x.png': png, 'tool.sh': 'rm -rf /', '.integra/shared.json': '{}', '.obsidian/app.json': '{}' });
  const { docs, errors } = await env.open();
  const paths = docs.live().map(([, e]) => `${e.kind}:${e.path}`).sort();
  assert.deepEqual(paths, ['blob:media/x.png', 'text:A.md', 'text:sub/B.txt']);
  assert.equal(await textOf(docs, 'A.md'), '# A\n');
  assert.equal(docs.live().find(([, e]) => e.kind === 'blob')[1].hash, sha(png));
  assert.deepEqual(errors, []);
});

test('a member\'s edit is written to the file, and an outside edit reaches the document', async (t) => {
  const env = await setup(t, { 'Note.md': 'one\n' });
  const { docs } = await env.open();
  const doc = await docs.text(idOf(docs, 'Note.md'));
  doc.transact(() => doc.getText('body').insert(0, 'peer: '), 'peer');
  await until(async () => (await env.read('Note.md')) === 'peer: one\n');
  await fs.writeFile(path.join(env.root, 'Note.md'), 'peer: one\nfrom finder\n');
  await until(() => doc.getText('body').toString() === 'peer: one\nfrom finder\n');
});

test('an outside edit between a bridge write and its agreement stat is not marked already synced', async t => {
  const env = await setup(t, { 'Note.md': 'one\n' });
  const { docs, vault, bridge, store } = await env.open();
  vault.onExternalChange = null; clearInterval(bridge.sweepTimer);
  const write = vault.write.bind(vault);
  vault.write = async (...args) => {
    const result = await write(...args);
    await fs.writeFile(path.join(env.root, 'Note.md'), args[1] + 'outside\n');
    return result;
  };
  const doc = await docs.text(idOf(docs, 'Note.md'));
  doc.transact(() => doc.getText('body').insert(0, 'peer: '), 'peer');
  await until(async () => (await env.read('Note.md')).includes('outside'));
  await bridge.queue(() => {}); await store.flush();
  await bridge.reconcile();
  assert.equal(doc.getText('body').toString(), 'peer: one\noutside\n');
});

test('an outside edit and a member edit arriving together both survive', async (t) => {
  const env = await setup(t, { 'Note.md': 'top\n\nbottom\n' });
  const { docs } = await env.open();
  const doc = await docs.text(idOf(docs, 'Note.md'));
  await fs.writeFile(path.join(env.root, 'Note.md'), 'top\n\nbottom, edited outside\n');
  doc.transact(() => doc.getText('body').insert(0, 'MEMBER '), 'peer');
  const want = 'MEMBER top\n\nbottom, edited outside\n';
  await until(async () => doc.getText('body').toString() === want && (await env.read('Note.md')) === want);
});

test('renames keep the file id either way; a member\'s delete goes to the Trash', async (t) => {
  const env = await setup(t, { 'Old.md': 'body\n', 'Gone.md': 'bye\n' });
  const { docs } = await env.open();
  const id = idOf(docs, 'Old.md');
  await fs.rename(path.join(env.root, 'Old.md'), path.join(env.root, 'Renamed here.md'));
  await until(() => docs.entry(id)?.path === 'Renamed here.md');
  docs.update(id, { path: 'folder/Renamed by member.md' }, 'peer');
  await until(async () => (await env.read('folder/Renamed by member.md')) === 'body\n');
  assert.equal(await env.read('Renamed here.md'), null);
  docs.remove(idOf(docs, 'Gone.md'), 'peer');
  await until(() => env.trashed.includes('Gone.md'));
  assert.equal(await env.read('Gone.md'), null);
});

test('a new file from a member appears; a hostile path is ignored', async (t) => {
  const env = await setup(t, {});
  const { docs } = await env.open();
  const id = docs.add('From member.md', 'text', {}, 'peer');
  const doc = await docs.text(id);
  doc.transact(() => doc.getText('body').insert(0, 'hello'), 'peer');
  await until(async () => (await env.read('From member.md')) === 'hello');
  for (const evil of ['../escape.md', '.integra/x.md', 'a/../../b.md', '/abs.md', 'run.command', 'ok\u202e.md']) {
    docs.index.transact(() => docs.files.set(crypto.randomBytes(16).toString('hex'), { path: evil, kind: 'text' }), 'peer');
  }
  await delay(500);
  assert.deepEqual((await fs.readdir(env.root)).sort(), ['From member.md']);
  assert.equal(await fs.readFile(path.join(env.base, 'escape.md'), 'utf8').catch(() => null), null);
});

test('changes made while Integra was closed are found on the next start', async (t) => {
  const env = await setup(t, { 'Disk.md': 'a\n', 'Doc.md': 'b\n', 'Both.md': 'c\n' });
  let s = await env.open();
  const ids = { disk: idOf(s.docs, 'Disk.md'), doc: idOf(s.docs, 'Doc.md'), both: idOf(s.docs, 'Both.md') };
  await s.close();
  // Closed: one file edited in another app, one document changed by a member, one both.
  await fs.writeFile(path.join(env.root, 'Disk.md'), 'a, edited while closed\n');
  await fs.writeFile(path.join(env.root, 'Both.md'), 'c, edited here\n');
  {
    const store = await new DocStore(env.data).open();
    const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    for (const [id, text] of [[ids.doc, 'member: '], [ids.both, 'member: ']]) {
      const doc = await docs.text(id); doc.transact(() => doc.getText('body').insert(0, text), 'peer');
    }
    await docs.close();
  }
  s = await env.open();
  assert.equal((await s.docs.text(ids.disk)).getText('body').toString(), 'a, edited while closed\n');
  await until(async () => (await env.read('Doc.md')) === 'member: b\n');
  await until(async () => (await env.read('Both.md')) === 'member: c\n');
  assert.equal(await env.read('Both (conflicted copy).md'), 'c, edited here\n', 'nothing typed is lost');
});

test('a blob is written only when the bytes match the index', async (t) => {
  const env = await setup(t, {});
  const needed = [];
  const { docs, bridge } = await env.open();
  bridge.onBlobNeeded = (id) => needed.push(id);
  const good = Buffer.from('picture bytes');
  const id = docs.add('media/pic.png', 'blob', { hash: sha(good), size: good.length }, 'peer');
  await until(() => needed.includes(id));
  await bridge.writeBlob(id, Buffer.from('tampered'));
  assert.equal(await env.read('media/pic.png'), null);
  await bridge.writeBlob(id, good);
  assert.equal(await env.read('media/pic.png'), 'picture bytes');
  assert.ok((await bridge.readBlob(id)).equals(good));
});

test('files too large to share are left alone, even beside a deleted note or after a shared file grows', async (t) => {
  const env = await setup(t, { 'Gone.md': 'bye\n', 'media/pic.png': 'picture bytes' });
  await fs.writeFile(path.join(env.root, 'Large.pdf'), '%PDF');
  await fs.truncate(path.join(env.root, 'Large.pdf'), BLOB_MAX + 1);
  const { docs, bridge, errors } = await env.open();
  const pic = idOf(docs, 'media/pic.png'), hash = docs.entry(pic).hash;
  assert.equal(idOf(docs, 'Large.pdf'), undefined);
  await fs.rm(path.join(env.root, 'Gone.md'));
  await fs.truncate(path.join(env.root, 'media/pic.png'), BLOB_MAX + 1);
  await bridge.reconcile();
  assert.equal(idOf(docs, 'Gone.md'), undefined);
  assert.equal(docs.entry(pic).hash, hash, 'members keep the last shared version');
  assert.equal((await fs.stat(path.join(env.root, 'Large.pdf'))).size, BLOB_MAX + 1);
  assert.deepEqual(errors, []);
});


test('a checkpoint note already on disk keeps its identity when placement metadata is absent', async t => {
  const env = await setup(t, { 'Plan.md': 'plan one\n' });
  const session = await env.open(), { docs, store, vault } = session;
  const id = idOf(docs, 'Plan.md');
  await session.bridge.stop();
  // A checkpoint carries document identity/content; local placement metadata can be absent.
  store.setSynced(id, null);
  const bridge = new Bridge({ docs, store, vault, trash: env.trash, sweepMs: 700 });
  const close = session.close;
  session.close = async () => { await bridge.stop(); await close(); };
  await bridge.start();
  assert.deepEqual(docs.live().map(([key]) => key), [id], 'placing a checkpoint is not a new file import');
  await fs.writeFile(path.join(env.root, 'Plan.md'), 'plan one\ncontinued\n');
  await until(() => docs.loaded(id)?.getText('body').toString() === 'plan one\ncontinued\n');
  assert.equal(await env.read('Plan.md'), 'plan one\ncontinued\n');
  assert.equal(docs.live().length, 1);
});
