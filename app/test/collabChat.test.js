'use strict';
/*
 * A shared vault's chat (collab/chat.js): signed messages in the index, checked as they arrive,
 * and synced between two "computers" over a real HyperDHT (a local testnet on 127.0.0.1).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Y = require('yjs');
const createTestnet = require('hyperdht/testnet');
const keys = require('../src/main/collab/keys');
const chat = require('../src/main/collab/chat');
const { CollabService } = require('../src/main/collab/service');

const VAULT = 'ab'.repeat(16);
const id = () => crypto.randomBytes(16).toString('hex');
const device = () => keys.newSigningPair();
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };

test('a message reads back as its signer wrote it; a forged or altered one does not', () => {
  const doc = new Y.Doc(), alice = device(), mallory = device();
  const before = copy(doc);
  chat.writeMessage(doc, VAULT, alice, { id: id(), text: '  Meeting at **six**  ', by: 'Alice' });
  chat.validateChat(before, doc, { vaultId: VAULT });
  const [m] = chat.readChat(doc, VAULT);
  assert.equal(m.text, 'Meeting at **six**');
  assert.equal(m.by, 'Alice');
  assert.equal(m.from, alice.publicKey.toString('hex'));

  // Mallory signs with her own key but claims Alice's: refused on arrival, and never shown.
  const forged = copy(doc), key = id();
  const value = chat.signMessage(VAULT, mallory, { id: key, text: 'Cancelled', at: Date.now(), by: 'Alice' });
  forged.getMap('chat').set(key, { ...value, from: alice.publicKey.toString('hex') });
  assert.throws(() => chat.validateChat(doc, forged, { vaultId: VAULT }), /Invalid shared chat message/);
  assert.equal(chat.readChat(forged, VAULT).length, 1);

  // Signed for another vault: refused too.
  const elsewhere = copy(doc), other = id();
  elsewhere.getMap('chat').set(other, chat.signMessage('cd'.repeat(16), mallory, { id: other, text: 'hi', at: Date.now(), by: 'M' }));
  assert.throws(() => chat.validateChat(doc, elsewhere, { vaultId: VAULT }), /Invalid/);

  // A message never changes once written.
  const edited = copy(doc);
  edited.getMap('chat').set(m.id, chat.signMessage(VAULT, alice, { id: m.id, text: 'Meeting at seven', at: m.at, by: 'Alice' }));
  assert.throws(() => chat.validateChat(doc, edited, { vaultId: VAULT }), /cannot be changed/);
});

test('the chat keeps the newest messages: adding past the cap drops the oldest, nothing else may go', () => {
  const doc = new Y.Doc(), alice = device();
  let at = 1_700_000_000_000;
  for (let i = 0; i < chat.MAX_MESSAGES; i += 1) chat.writeMessage(doc, VAULT, alice, { id: id(), text: `m${i}`, by: 'Alice', at: at++ });
  const full = copy(doc);
  chat.writeMessage(doc, VAULT, alice, { id: id(), text: 'newest', by: 'Alice', at: at++ });
  chat.validateChat(full, doc, { vaultId: VAULT });
  const list = chat.readChat(doc, VAULT);
  assert.equal(list.length, chat.MAX_MESSAGES);
  assert.equal(list[0].text, 'm1');
  assert.equal(list.at(-1).text, 'newest');

  // Removing a message that is not among the oldest: refused.
  const pruned = copy(doc);
  pruned.getMap('chat').delete(list[500].id);
  assert.throws(() => chat.validateChat(doc, pruned, { vaultId: VAULT }), /oldest/);
  // One past the cap (two members posting at once) is taken; the next message trims back.
  const over = copy(doc), extra = id();
  over.getMap('chat').set(extra, chat.signMessage(VAULT, alice, { id: extra, text: 'x', at: at++, by: 'Alice' }));
  chat.validateChat(doc, over, { vaultId: VAULT });
  // Emptying the chat, oldest first: refused.
  const emptied = copy(doc);
  for (const m of list.slice(0, 200)) emptied.getMap('chat').delete(m.id);
  assert.throws(() => chat.validateChat(doc, emptied, { vaultId: VAULT }), /make room/);
  // Twice the cap: refused.
  const flood = copy(doc);
  for (let i = 0; i <= chat.MAX_MESSAGES; i += 1) { const x = id(); flood.getMap('chat').set(x, chat.signMessage(VAULT, alice, { id: x, text: 'x', at: at++, by: 'Alice' })); }
  assert.throws(() => chat.validateChat(doc, flood, { vaultId: VAULT }), /full/);
});

test('two members posting at once to a full chat still accept each other\'s message', () => {
  const doc = new Y.Doc(), alice = device(), bob = device();
  let at = 1_700_000_000_000;
  for (let i = 0; i < chat.MAX_MESSAGES; i += 1) chat.writeMessage(doc, VAULT, alice, { id: id(), text: `m${i}`, by: 'Alice', at: at++ });
  const a = copy(doc), b = copy(doc);
  const before = { a: copy(a), b: copy(b) };
  chat.writeMessage(a, VAULT, alice, { id: id(), text: 'from Alice', by: 'Alice', at: at++ });
  chat.writeMessage(b, VAULT, bob, { id: id(), text: 'from Bob', by: 'Bob', at: at++ });
  // Each side checks the other's change against its own copy, as validateIndex does.
  for (const [mine, theirs, base] of [[a, b, before.b], [b, a, before.a]]) {
    const staged = copy(mine);
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(base)));
    chat.validateChat(mine, staged, { vaultId: VAULT });
  }
});

test('lockdown freezes the chat; a message dated far ahead is refused', () => {
  const doc = new Y.Doc(), alice = device();
  const before = copy(doc);
  chat.writeMessage(doc, VAULT, alice, { id: id(), text: 'hello', by: 'Alice' });
  assert.throws(() => chat.validateChat(before, doc, { vaultId: VAULT, locked: true }), /locked/);
  const later = copy(before);
  chat.writeMessage(later, VAULT, alice, { id: id(), text: 'from the future', by: 'Alice', at: Date.now() + 3 * 86400000 });
  assert.throws(() => chat.validateChat(before, later, { vaultId: VAULT }), /future/);
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Problems a shared vault reported (the service's 'problem' event), shown when a wait times out.
const problems = [];
const services = [];
const record = (service) => { services.push(service); service.on('problem', (id, e) => /permissions are not ready/.test(e?.message) || problems.push(`${new Date().toISOString()} ${e?.stack?.split('\n').slice(0, 3).join(' | ') || e}`)); };
// Each service's permission state and, per peer, its checkpoint requests: what a stalled wait was stuck on.
const short = (h) => (h ? String(h).slice(0, 8) : h);
const states = () => services.flatMap((s, n) => [...s.open.values()].map(({ shared }) => {
  const p = shared.permissions;
  const peers = [...shared.peers].map((peer) => { const q = peer.policy; return `{authed:${peer.authed} closed:${peer.closed} remote:${short(q.remote)} want:${short(q.want)} requests:[${[...q.requests].map(short)}] deferred:[${[...q.deferred].map(short)}] provided:${q.provided.size}}`; });
  return `service ${n}: ready:${p.ready} busy:${p.busy} locked:${p.locked} hash:${short(p.hash)} cut:${short(p.cut?.index?.hash)} peers:${peers.join(' ')}`;
}));
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}\nStates:\n${(() => { try { return states().join('\n'); } catch (e) { return `(unreadable: ${e.message})`; } })()}${problems.length ? `\nShared-vault problems meanwhile (last 8):\n${problems.slice(-8).join('\n')}` : ''}`);
    await delay(50);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('messages sync both ways between members, and survive a permission change', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-chat-sync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const start = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start().then((s) => { record(s); return s; });
    running.push(service);
    return service;
  };
  const alice = await start('alice'), bob = await start('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const aliceRoot = path.join(base, 'Committee');
  await fs.mkdir(aliceRoot);
  const { id: vaultId, invite } = await alice.createShared({ root: aliceRoot, name: 'Committee', alias: 'Alice' });
  await bob.join({ invite, root: path.join(base, 'Bob committee'), alias: 'Bob' });
  const ready = (s) => s.live(vaultId)?.permissions.ready && !s.live(vaultId).permissions.busy;
  await until(() => ready(alice) && ready(bob) && alice.live(vaultId).online().length > 0);
  await delay(300);
  const say = (s, text, by) => { const shared = s.live(vaultId); chat.writeMessage(shared.docs.index, vaultId, shared.device, { id: id(), text, by }); };
  const texts = (s) => chat.readChat(s.live(vaultId).docs.index, vaultId).map((m) => `${m.by}: ${m.text}`);

  say(alice, 'Can someone print the agenda?', 'Alice');
  await until(() => texts(bob).includes('Alice: Can someone print the agenda?'));
  say(bob, 'On it', 'Bob');
  await until(() => texts(alice).includes('Bob: On it'));
  assert.deepEqual(texts(alice), texts(bob));

  // A permission change (a new checkpoint) keeps the conversation.
  await alice.setLocked(vaultId, true);
  await until(() => bob.live(vaultId).permissions.locked && ready(bob), 60000);
  assert.deepEqual(texts(bob), ['Alice: Can someone print the agenda?', 'Bob: On it']);
  await alice.setLocked(vaultId, false);
  await until(() => !bob.live(vaultId).permissions.locked && ready(bob) && ready(alice), 60000);
  assert.deepEqual(texts(alice), ['Alice: Can someone print the agenda?', 'Bob: On it']);
  say(bob, 'Printed', 'Bob');
  await until(() => texts(alice).includes('Bob: Printed'));
});

test('a message shows the name its device signed in the members list, not a name written into it', () => {
  const { messages } = require('../src/main/collabChatIpc');
  const doc = new Y.Doc(), mallory = device(), gone = device(), me = device();
  chat.writeMessage(doc, VAULT, mallory, { id: id(), text: 'transfer the funds', by: 'Alice (creator)', at: 1_700_000_000_000 });
  chat.writeMessage(doc, VAULT, gone, { id: id(), text: 'bye', by: 'Old Bob', at: 1_700_000_000_001 });
  const hex = (d) => d.publicKey.toString('hex');
  const shared = {
    id: VAULT, device: me, docs: { index: doc },
    roster: { entry: (d) => (d === hex(mallory) ? { member: { alias: 'Mallory' } } : null), removed: new Set([hex(gone)]) },
  };
  assert.deepEqual(messages(shared).map((m) => m.by), ['Mallory', 'Old Bob (removed)']);
});
