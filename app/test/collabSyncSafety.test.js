'use strict';
/*
 * Shared-vault sync never loses what is on this computer: a log torn by a crash, a note whose
 * history was lost here, and a media file changed here while a member changed it too.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Y = require('yjs');
const { Vault } = require('../src/main/vault');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-sync-safety-')));
  const root = path.join(base, 'vault'), data = path.join(base, 'data');
  await fs.mkdir(root);
  for (const [rel, content] of Object.entries(seed)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), content);
  }
  const env = { base, root, data, sessions: [] };
  env.open = async () => {
    const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
    const store = await new DocStore(data).open();
    const docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    const errors = [];
    const bridge = new Bridge({ docs, store, vault, trash: async () => { throw new Error('nothing may be trashed here'); }, onError: (e) => errors.push(e), sweepMs: 500 });
    await bridge.start();
    const session = { vault, store, docs, bridge, errors };
    session.close = async () => { await bridge.stop(); await docs.close(); await vault.close(); };
    env.sessions.push(session);
    return session;
  };
  env.read = (rel) => fs.readFile(path.join(root, rel)).catch(() => null);
  t.after(async () => {
    for (const s of env.sessions) await s.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  });
  return env;
}

const idOf = (docs, rel) => docs.live().find(([, e]) => e.path === rel)?.[0];

test('a record torn by a crash is cut off, so edits appended after it still load', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-torn-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = 'cd'.repeat(16), doc = new Y.Doc();
  let store = await new DocStore(dir).open();
  doc.on('update', (u) => store.append(id, u));
  doc.getText('body').insert(0, 'before the crash');
  await store.close();
  // A crash mid-append: a length prefix promising more bytes than were written.
  const torn = Buffer.alloc(4 + 3); torn.writeUInt32BE(1000, 0);
  await fs.appendFile(path.join(dir, 'docs', `${id}.ylog`), torn);
  store = await new DocStore(dir).open();
  const after = await store.hydrate(id, new Y.Doc());
  assert.equal(after.getText('body').toString(), 'before the crash');
  after.on('update', (u) => store.append(id, u));
  after.getText('body').insert(0, 'and after: ');
  await store.close();
  const again = await (await new DocStore(dir).open()).hydrate(id, new Y.Doc());
  assert.equal(again.getText('body').toString(), 'and after: before the crash');
});

test('a note whose shared history was lost on this computer is kept as it is, not emptied', async (t) => {
  const env = await setup(t, { 'Note.md': 'every word of it\n' });
  let s = await env.open();
  const fileId = idOf(s.docs, 'Note.md');
  await s.close();
  await fs.rm(path.join(env.data, 'docs', `${fileId}.ylog`));
  s = await env.open();
  await delay(1200); // two sweeps
  assert.equal(String(await env.read('Note.md')), 'every word of it\n');
  assert.ok(s.errors.some((e) => /lost its copy of the note’s shared history/.test(e.message)));
  assert.ok(s.store.lost.has(fileId) && s.store.digest()[fileId] !== undefined, 'advertised as missing, so members resend it');
  // Edited as a plain file meanwhile, then a member sends the history: theirs is the note, and
  // what only this computer had is kept beside it.
  await fs.writeFile(path.join(env.root, 'Note.md'), 'every word of it\nand a line written meanwhile\n');
  await delay(700);
  const peer = new Y.Doc({ guid: fileId }); peer.getText('body').insert(0, 'every word of it\n');
  const recovered = await s.docs.text(fileId);
  Y.applyUpdate(recovered, Y.encodeStateAsUpdate(peer), { authenticated: true, remote: true });
  s.store.restore(fileId, recovered, true); // the protocol validates a complete signed snapshot before clearing loss
  // The preserved copy is written before the canonical note and agreement are restored.
  await until(async () => String(await env.read('Note (conflicted copy).md')) === 'every word of it\nand a line written meanwhile\n'
    && String(await env.read('Note.md')) === 'every word of it\n' && !s.store.lost.has(fileId));
  assert.equal(String(await env.read('Note.md')), 'every word of it\n');
  assert.equal(s.store.lost.has(fileId), false);
});

test('a lost file list leaves the folder alone instead of sharing every file again as new', async (t) => {
  const env = await setup(t, { 'A.md': 'a\n', 'B.md': 'b\n' });
  let s = await env.open();
  const ids = s.docs.live().map(([id]) => id).sort();
  await s.close();
  await fs.rm(path.join(env.data, 'docs', 'index.ylog'));
  s = await env.open();
  await delay(1200);
  assert.deepEqual(s.docs.live().map(([id]) => id), [], 'nothing imported as new');
  assert.ok(s.errors.some((e) => /lost its copy of the vault’s shared file list/.test(e.message)));
  assert.equal(String(await env.read('A.md')), 'a\n');
  assert.ok(ids.length === 2);
});

/** A member's change to `fileId`'s entry, made from `from` (what they had seen), set to win. */
function memberChange(docs, from, fileId, patch) {
  for (const clientID of [1, 0xfffffffe]) {
    const other = new Y.Doc(); other.clientID = clientID;
    Y.applyUpdate(other, from);
    other.getMap('files').set(fileId, { ...other.getMap('files').get(fileId), ...patch });
    const trial = new Y.Doc(); Y.applyUpdate(trial, Y.encodeStateAsUpdate(docs.index)); Y.applyUpdate(trial, Y.encodeStateAsUpdate(other));
    if (trial.getMap('files').get(fileId).hash === patch.hash) return Y.encodeStateAsUpdate(other);
  }
  throw new Error('no member change wins');
}

test('a picture changed here while a member changed it too: theirs arrives, ours is kept beside it', async (t) => {
  const first = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
  const env = await setup(t, { 'x.png': first });
  const s = await env.open();
  const fileId = idOf(s.docs, 'x.png');
  const before = Y.encodeStateAsUpdate(s.docs.index); // what the member had seen
  const ours = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]), theirs = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3]);
  await fs.writeFile(path.join(env.root, 'x.png'), ours);
  // Publishing the index precedes the async disk agreement; the peer sees a finished version.
  await until(() => s.docs.entry(fileId).hash === sha(ours) && s.store.synced(fileId)?.hash === sha(ours) && s.store.synced(fileId)?.mine);
  Y.applyUpdate(s.docs.index, memberChange(s.docs, before, fileId, { hash: sha(theirs), size: theirs.length }), 'peer');
  await s.bridge.writeBlob(fileId, theirs);
  assert.deepEqual(await env.read('x.png'), theirs);
  assert.deepEqual(await env.read('x (conflicted copy).png'), ours);
});

test('a picture changed here and then changed again by a member who saw it: simply replaced', async (t) => {
  const env = await setup(t, { 'x.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]) });
  const s = await env.open();
  const fileId = idOf(s.docs, 'x.png');
  const ours = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]), theirs = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3]);
  await fs.writeFile(path.join(env.root, 'x.png'), ours);
  // Publishing the index precedes the async disk agreement; the peer sees a finished version.
  await until(() => s.docs.entry(fileId).hash === sha(ours) && s.store.synced(fileId)?.hash === sha(ours) && s.store.synced(fileId)?.mine);
  const seen = Y.encodeStateAsUpdate(s.docs.index);
  Y.applyUpdate(s.docs.index, memberChange(s.docs, seen, fileId, { hash: sha(theirs), size: theirs.length }), 'peer');
  await s.bridge.writeBlob(fileId, theirs);
  assert.deepEqual(await env.read('x.png'), theirs);
  assert.equal(await env.read('x (conflicted copy).png'), null);
});

test('a note loaded again while its last edit is still being saved comes back with that edit', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-store-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new DocStore(dir).open(), id = 'a'.repeat(32);
  const doc = new Y.Doc(); doc.getText('body').insert(0, 'kept');
  store.append(id, Y.encodeStateAsUpdate(doc), doc); // not awaited: the note went idle and is reopened at once
  const again = await store.hydrate(id, new Y.Doc());
  assert.equal(again.getText('body').toString(), 'kept');
});
