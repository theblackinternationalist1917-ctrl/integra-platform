'use strict';
/*
 * Members talking over in-memory connections (no network): joining, live edits, relaying
 * through a third member, catching up after time apart, and refusing what should be refused.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { duplexPair } = require('node:stream');
const Y = require('yjs');
const { Awareness, encodeAwarenessUpdate } = require('y-protocols/awareness');
const keys = require('../src/main/collab/keys');
const { newTicket, admitWithTicket } = require('../src/main/collab/admission');
const { encode } = require('../src/main/collab/wire');
const { until, room, connect } = require('./collabRoom');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = async (m, rel) => {
  const id = m.docs.live().find(([, e]) => e.path === rel)?.[0];
  return id ? (await m.docs.text(id)).getText('body').toString() : null;
};

test('a new member downloads the vault, and edits then flow both ways live', async (t) => {
  const r = await room(t);
  const png = Buffer.from('89504e47fake', 'hex');
  const a = await r.member('alice', { 'Welcome.md': '# Hello\n', 'notes/Plan.md': 'step one\n', 'media/pic.png': png });
  const b = await r.member('bob');
  connect(a, b);
  await until(async () => (await b.read('Welcome.md')) === '# Hello\n' && (await b.read('notes/Plan.md')) === 'step one\n');
  await until(async () => (await fs.readFile(path.join(r.base, 'bob', 'media/pic.png')).catch(() => Buffer.alloc(0))).equals(png));
  await a.write('Welcome.md', '# Hello\n\nFrom Alice.\n');
  await until(async () => (await b.read('Welcome.md')) === '# Hello\n\nFrom Alice.\n');
  await b.write('notes/Plan.md', 'step one\nstep two (Bob)\n');
  await until(async () => (await a.read('notes/Plan.md')) === 'step one\nstep two (Bob)\n');
  await b.write('New from Bob.md', 'fresh');
  await until(async () => (await a.read('New from Bob.md')) === 'fresh');
  assert.deepEqual(a.online(), [b.device.publicKey.toString('hex')]);
});

test('typing at the same moment on both sides converges to the same text', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Shared.md': 'The quick fox.\n' });
  const b = await r.member('bob');
  const { pa, pb } = connect(a, b);
  await until(async () => (await textOf(b, 'Shared.md')) === 'The quick fox.\n');
  await until(() => b.permissions.ready && pa.policy.ready && pb.policy.ready);
  const docA = await a.docs.text(a.docs.live()[0][0]);
  const docB = await b.docs.text(b.docs.live()[0][0]);
  docA.transact(() => docA.getText('body').insert(4, 'very '), 'renderer');
  docB.transact(() => docB.getText('body').insert(9, ' brown'), 'renderer');
  await until(() => docA.getText('body').toString() === docB.getText('body').toString() && docA.getText('body').toString().includes('brown'));
  assert.equal(docA.getText('body').toString(), 'The very quick brown fox.\n');
  await until(async () => (await a.read('Shared.md')) === 'The very quick brown fox.\n' && (await b.read('Shared.md')) === 'The very quick brown fox.\n');
});

test('members who cannot reach each other sync through one they both reach', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Chain.md': 'start\n' });
  const b = await r.member('bob');
  const c = await r.member('carol');
  connect(a, b);
  connect(b, c);
  await until(async () => (await c.read('Chain.md')) === 'start\n');
  await a.write('Chain.md', 'start\nfrom alice, via bob\n');
  await until(async () => (await c.read('Chain.md')) === 'start\nfrom alice, via bob\n');
  await c.write('Chain.md', 'carol was here\nstart\nfrom alice, via bob\n');
  await until(async () => (await a.read('Chain.md')) === 'carol was here\nstart\nfrom alice, via bob\n');
});

test('simultaneous new members receive an image through a courier whose bytes arrive later', async t => {
  const r = await room(t), png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fixture image')]);
  const a = await r.member('alice', { 'Chain.md': 'chain', 'Pic.png': png });
  const b = await r.member('bob'), c = await r.member('carol');
  const readBlob = a.bridge.readBlob.bind(a.bridge);
  a.bridge.readBlob = async () => null;
  const fileId = a.docs.live().find(([, entry]) => entry.path === 'Pic.png')[0];
  const ab = connect(a, b), bc = connect(b, c);
  await until(() => bc.pa.deferredBlobs.has(fileId));
  // The mocked source reader bypasses the bridge queue's unavailable callback.
  // Wait for its request to register before injecting the availability event.
  await until(() => ab.pa.deferredBlobs.has(fileId));
  assert.ok(c.blobWants.has(fileId), 'the late member is waiting for the courier');
  a.bridge.readBlob = readBlob;
  await ab.pa.blobAvailable(fileId);
  const read = member => fs.readFile(path.join(member.root, 'Pic.png')).catch(() => Buffer.alloc(0));
  await until(async () => (await read(b)).equals(png) && (await read(c)).equals(png));
  assert.equal(bc.pa.deferredBlobs.has(fileId), false);
  assert.equal(ab.pa.closed || ab.pb.closed || bc.pa.closed || bc.pb.closed, false);
  assert.equal((c.problems || []).length, 0);
});

test('time apart: both sides edit offline, and meeting again merges everything', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'One.md': 'one\n', 'Two.md': 'two\n' });
  const b = await r.member('bob');
  let link = connect(a, b);
  await until(async () => (await b.read('Two.md')) === 'two\n');
  link.close();
  await until(() => a.online().length === 0 && b.online().length === 0);
  await a.write('One.md', 'one, by alice\n');
  await b.write('Two.md', 'two, by bob\n');
  await b.write('Three.md', 'three, by bob\n');
  await delay(1200);
  link = connect(a, b);
  await until(async () => (await a.read('Two.md')) === 'two, by bob\n' && (await a.read('Three.md')) === 'three, by bob\n' && (await b.read('One.md')) === 'one, by alice\n');
});

test('a member without the current key gets nothing and is disconnected', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Secret.md': 'private\n' });
  const mallory = await r.member('mallory', {}, { key: keys.newVaultKey() });
  const refused = new Promise((resolve) => a.once('refused', resolve));
  const { pa } = connect(a, mallory);
  await refused;
  await until(() => pa.closed);
  await delay(300);
  assert.equal(await mallory.read('Secret.md'), null);
  assert.equal(mallory.docs.live().length, 0);
});

test('malformed or premature messages end the connection without touching the vault', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n' });
  const attempts = [
    Buffer.from('garbage that is not a frame at all'),
    (() => { const b = Buffer.alloc(8); b.writeUInt32BE(0x7fffffff, 0); return b; })(),
    encode('UPDATE', { doc: 'index' }, Y.encodeStateAsUpdate(new Y.Doc())),
    encode('SYNC1', { doc: '../../etc' }, new Uint8Array(0)),
  ];
  for (const bytes of attempts) {
    const [x, y] = duplexPair();
    const peer = a.attach(x, { remoteKey: keys.newSigningPair().publicKey, handshakeHash: crypto.randomBytes(64) });
    y.write(bytes);
    await until(() => peer.closed);
    assert.equal(peer.authed, false);
  }
  assert.deepEqual(a.docs.live().map(([, e]) => e.path), ['Note.md']);
});

test('presence crosses over: who is here, in which note', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n' });
  const b = await r.member('bob');
  connect(a, b);
  await until(() => b.online().length === 1);
  const editor = new Awareness(new Y.Doc());
  editor.setLocalState({ user: { name: 'Alice\u202e', color: '#a33' }, note: a.docs.live()[0][0] });
  a.applyAwareness(encodeAwarenessUpdate(editor, [editor.clientID]), 'renderer');
  await until(() => b.presence().length === 1);
  assert.deepEqual(b.presence().map((p) => [p.alias, p.note]), [['Alice', a.docs.live()[0][0]]]);
  editor.destroy();
});

// --- admission and the limits on strangers (the 2026-10-02 audit) ------------------------------

test('a device with the vault key but no credential from the creator gets nothing', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Secret.md': 'private\n' });
  const mallory = await r.member('mallory', {}, { credential: null });
  const forged = await r.member('forger', {}, { credential: admitWithTicket(r.id, newTicket(r.id, keys.newSigningPair().secretKey), keys.newSigningPair()) });
  for (const intruder of [mallory, forged]) {
    const { pa } = connect(a, intruder);
    await until(() => pa.closed);
    assert.equal(pa.authed, false);
  }
  await delay(300);
  assert.equal(await mallory.read('Secret.md'), null);
  assert.equal(await forged.read('Secret.md'), null);
});

test('a device on a revoked invite is refused at the door', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Secret.md': 'private\n' });
  const ticket = newTicket(r.id, r.admin.secretKey);
  const device = keys.newSigningPair();
  const bob = await r.member('bob', {}, { device, credential: r.credentialFor(device, { ticket }) });
  a.roster.revoke({ removed: [], tickets: [bob.credential.t] });
  const { pa } = connect(a, bob);
  await until(() => pa.closed);
  assert.equal(pa.authed, false);
  assert.equal(await bob.read('Secret.md'), null);
});

test('a connection that does not prove itself in time is dropped, and strangers get few slots', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n' }, { authMs: 300 });
  const [x] = duplexPair();
  const silent = a.attach(x, { remoteKey: keys.newSigningPair().publicKey, handshakeHash: crypto.randomBytes(64) });
  await until(() => silent.closed, 3000);
  // At most 4 waiting from one address, and 16 in all.
  const from = (host) => a.attach(duplexPair()[0], { remoteKey: keys.newSigningPair().publicKey, handshakeHash: crypto.randomBytes(64), remoteHost: host });
  const same = Array.from({ length: 6 }, () => from('203.0.113.9'));
  assert.equal(same.filter(Boolean).length, 4);
  const many = Array.from({ length: 20 }, (_, i) => from(`198.51.100.${i}`));
  assert.equal(many.filter(Boolean).length, 12);
  for (const p of [...same, ...many]) p?.close();
});

test('before proving itself, a connection may not send a large frame', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n' });
  const [x, y] = duplexPair();
  const peer = a.attach(x, { remoteKey: keys.newSigningPair().publicKey, handshakeHash: crypto.randomBytes(64) });
  const head = Buffer.alloc(4); head.writeUInt32BE(1024 * 1024, 0);
  y.write(head);
  await until(() => peer.closed);
});

test('a member cannot grow a document past what loads, and the rest keeps syncing', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n', 'Other.md': 'other\n' }, { docLimit: 64 * 1024 });
  const b = await r.member('bob');
  const { pa, pb } = connect(a, b);
  await until(async () => (await b.read('Note.md')) === 'x\n' && (await b.read('Other.md')) === 'other\n');
  // Checkpoint files become visible before the verified document generation is installed.
  await until(() => b.permissions.ready && pa.policy.ready && pb.policy.ready);
  const noteId = a.docs.live().find(([, e]) => e.path === 'Note.md')[0];
  const otherId = a.docs.live().find(([, e]) => e.path === 'Other.md')[0];
  const problems = [];
  a.on('problem', (e) => problems.push(e.message));
  const docB = await b.docs.text(noteId);
  docB.transact(() => docB.getText('body').insert(0, 'y'.repeat(100 * 1024)), 'renderer');
  await until(() => problems.some((m) => /more than a shared note can hold/.test(m)));
  assert.equal((await a.docs.text(noteId)).getText('body').toString(), 'x\n');
  // The connection stays, and other notes still cross.
  const otherB = await b.docs.text(otherId);
  otherB.transact(() => otherB.getText('body').insert(0, 'still syncing '), 'renderer');
  await until(async () => (await a.read('Other.md')) === 'still syncing other\n');
  assert.equal(pa.closed, false);
});

test('a large note rewritten whole many times is never refused: the document is measured, not its history', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Big.md': 'start\n' }, { docLimit: 512 * 1024 });
  const b = await r.member('bob');
  const { pa, pb } = connect(a, b);
  await until(async () => (await b.read('Big.md')) === 'start\n');
  await until(() => b.permissions.ready && pa.policy.ready && pb.policy.ready);
  const id = a.docs.live()[0][0];
  const problems = [];
  a.on('problem', (e) => problems.push(e.message));
  const docB = await b.docs.text(id);
  let text = '';
  for (let i = 0; i < 12; i += 1) {
    text = `${i}`.repeat(100 * 1024); // ~100 KiB, rewritten whole: 12 versions is 1.2 MiB of history
    docB.transact(() => { const y = docB.getText('body'); y.delete(0, y.length); y.insert(0, text); }, 'renderer');
    await until(async () => (await a.docs.text(id)).getText('body').toString() === text);
  }
  assert.deepEqual(problems.filter((m) => /can hold/.test(m)), []);
});

test('a member deleted from the shared list is put back, and cannot rename anyone', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'x\n' });
  const b = await r.member('bob');
  const c = await r.member('carol');
  connect(a, b); connect(b, c);
  for (const m of [a, b, c]) m.announce(m === a ? 'Alice' : m === b ? 'Bob' : 'Carol', 0);
  await until(() => a.members().length === 3 && c.members().length === 3);
  await until(() => [a, b, c].every(m => m.permissions.ready && [...m.peers].every(peer => peer.policy.ready)));
  const bob = b.device.publicKey.toString('hex');
  // Carol deletes Bob from the index, and writes him a new name.
  c.docs.index.transact(() => { c.docs.devices.delete(bob); c.docs.members.set(bob, { alias: 'Mallory', color: 1, lastSeen: Date.now() + 1e6, sig: '0'.repeat(128) }); }, 'local');
  await until(() => a.docs.devices.has(bob) && a.docs.members.get(bob)?.alias === 'Bob');
  await until(() => a.members().map((m) => m.alias).sort().join() === 'Alice,Bob,Carol');
  assert.ok(!a.members().some((m) => m.alias === 'Mallory'));
});

test('an edit made while a connection is still proving itself arrives, and so do later ones', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Note.md': 'one\n' });
  const b = await r.member('bob');
  let link = connect(a, b);
  await until(async () => (await b.read('Note.md')) === 'one\n');
  link.close();
  await until(() => a.online().length === 0 && b.online().length === 0);
  const doc = await a.docs.text(a.docs.live()[0][0]);
  link = connect(a, b);
  doc.transact(() => doc.getText('body').insert(0, 'zero\n'), 'renderer'); // before either side has proved itself
  await until(async () => (await b.read('Note.md')) === 'zero\none\n');
  doc.transact(() => doc.getText('body').insert(doc.getText('body').length, 'two\n'), 'renderer');
  await until(async () => (await b.read('Note.md')) === 'zero\none\ntwo\n');
});

test('a late read-only member fetches the current PDF after its checkpoint version was replaced', async t => {
  const r = await room(t), oldPdf = Buffer.from('old PDF checkpoint bytes'), newPdf = Buffer.from('administrator updated PDF bytes');
  const a = await r.member('alice', { 'Report.pdf': oldPdf }), b = await r.member('bob');
  const read = member => fs.readFile(path.join(member.root, 'Report.pdf')).catch(() => Buffer.alloc(0));
  connect(a, b); await until(async () => (await read(b)).equals(oldPdf));
  const fileId = a.docs.live().find(([, entry]) => entry.path === 'Report.pdf')[0];
  await a.changePermissions({ readOnly: [fileId] });
  await until(() => b.permissions.ready && b.permissions.hash === a.permissions.hash);
  await a.write('Report.pdf', newPdf); await until(async () => (await read(b)).equals(newPdf));
  const c = await r.member('carol'); connect(b, c);
  await until(async () => (await read(c)).equals(newPdf));
  assert.ok(c.permissions.readOnly.has(fileId));
});
