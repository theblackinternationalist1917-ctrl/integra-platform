'use strict';
/*
 * Comments on notes in a shared vault (collab/noteComments.js): signed entries in the index,
 * checked as they arrive — who may write, change and remove them, and what a reader leaves out.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const nc = require('../src/main/collab/noteComments');

const VAULT = 'ab'.repeat(16);
const FILE = 'cd'.repeat(16);
const id = () => crypto.randomBytes(16).toString('hex');
const device = () => keys.newSigningPair();
const hex = (d) => d.publicKey.toString('hex');
const copy = (doc) => { const out = new Y.Doc(); Y.applyUpdate(out, Y.encodeStateAsUpdate(doc)); return out; };
const anchor = { s: { type: null, tname: 'body', item: null, assoc: 0 }, e: { type: null, tname: 'body', item: null, assoc: -1 }, o: 3 };
const start = (doc, who, text = 'Is this right?') => nc.writeThread(doc, VAULT, who, { id: id(), file: FILE, anchor, quote: 'the figure', text, by: 'Alice' });

test('a thread, its replies and its resolution read back together, as their writers signed them', () => {
  const doc = new Y.Doc(), alice = device(), bob = device();
  const before = copy(doc);
  const thread = start(doc, alice);
  nc.validateComments(before, doc, { vaultId: VAULT });
  nc.writeReply(doc, VAULT, bob, { id: id(), file: FILE, to: thread.id, text: ' Yes. ', by: 'Bob' });
  nc.writeState(doc, VAULT, bob, { file: FILE, to: thread.id, open: false, by: 'Bob' });
  nc.validateComments(before, doc, { vaultId: VAULT });
  const [t] = nc.readComments(doc, VAULT, FILE);
  assert.equal(t.text, 'Is this right?');
  assert.equal(t.from, hex(alice));
  assert.equal(t.q, 'the figure');
  assert.equal(t.open, false);
  assert.deepEqual(t.replies.map((r) => [r.text, r.from]), [['Yes.', hex(bob)]]);
  nc.writeState(doc, VAULT, alice, { file: FILE, to: thread.id, open: true, by: 'Alice' });
  assert.equal(nc.readComments(doc, VAULT, FILE)[0].open, true, 'a later state replaces an earlier one');
  assert.equal(doc.getMap('comments').size, 3, 'one state per thread');
  assert.deepEqual(nc.readComments(doc, VAULT, 'ef'.repeat(16)), [], 'another note has none of them');
});

test('forged, foreign and altered comments are refused on arrival and never shown', () => {
  const doc = new Y.Doc(), alice = device(), mallory = device();
  const thread = start(doc, alice);

  const forged = copy(doc), key = id();
  forged.getMap('comments').set(key, { ...doc.getMap('comments').get(thread.id), from: hex(mallory) });
  assert.throws(() => nc.validateComments(doc, forged, { vaultId: VAULT }), /Invalid shared comment/);
  assert.equal(nc.readComments(forged, VAULT).length, 1);

  const elsewhere = new Y.Doc();
  nc.writeThread(elsewhere, 'cd'.repeat(16), mallory, { id: key, file: FILE, anchor, quote: 'x', text: 'hi', by: 'M' });
  const moved = copy(doc); moved.getMap('comments').set(key, elsewhere.getMap('comments').get(key));
  assert.throws(() => nc.validateComments(doc, moved, { vaultId: VAULT }), /Invalid/);

  const edited = copy(doc);
  edited.getMap('comments').set(thread.id, { ...doc.getMap('comments').get(thread.id), text: 'changed' });
  assert.throws(() => nc.validateComments(doc, edited, { vaultId: VAULT }), /Invalid shared comment/);

  const rewritten = copy(doc), other = device();
  rewritten.getMap('comments').set(thread.id, nc.signEntry(VAULT, other, thread.id, 'c', { file: FILE, a: JSON.stringify(anchor), q: 'x', text: 'mine now', at: Date.now(), by: 'Eve' }));
  assert.throws(() => nc.validateComments(doc, rewritten, { vaultId: VAULT }), /cannot be changed/);
});

test('only a comment\'s writer or an administrator removes it; replies and state go with their thread', () => {
  const doc = new Y.Doc(), alice = device(), bob = device(), eve = device();
  const thread = start(doc, alice);
  const reply = nc.writeReply(doc, VAULT, bob, { id: id(), file: FILE, to: thread.id, text: 'ok', by: 'Bob' });
  nc.writeState(doc, VAULT, bob, { file: FILE, to: thread.id, open: false, by: 'Bob' });

  const bobDeletesThread = copy(doc);
  assert.throws(() => nc.removeEntry(bobDeletesThread, VAULT, thread.id, { device: bob }), /Only the writer/);

  const evil = copy(doc); evil.getMap('comments').delete(reply.id);
  assert.throws(() => nc.validateComments(doc, evil, { vaultId: VAULT, author: hex(eve) }), /Only the writer/);
  assert.doesNotThrow(() => nc.validateComments(doc, evil, { vaultId: VAULT, author: hex(bob) }));
  assert.doesNotThrow(() => nc.validateComments(doc, evil, { vaultId: VAULT, author: hex(eve), isAdmin: true }));

  const gone = copy(doc);
  nc.removeEntry(gone, VAULT, thread.id, { device: alice });
  assert.equal(gone.getMap('comments').size, 0);
  assert.doesNotThrow(() => nc.validateComments(doc, gone, { vaultId: VAULT, author: hex(alice) }));

  const orphaned = copy(doc); orphaned.getMap('comments').delete(thread.id);
  assert.throws(() => nc.validateComments(doc, orphaned, { vaultId: VAULT, author: hex(eve) }), /Only the writer/);
});

test('in lockdown nothing about comments may change; entries about gone things are left out, not refused', () => {
  const doc = new Y.Doc(), alice = device(), bob = device();
  const thread = start(doc, alice);
  const more = copy(doc); start(more, bob);
  assert.throws(() => nc.validateComments(doc, more, { vaultId: VAULT, locked: true }), /locked/);
  const fewer = copy(doc); fewer.getMap('comments').delete(thread.id);
  assert.throws(() => nc.validateComments(doc, fewer, { vaultId: VAULT, locked: true, author: hex(alice) }), /locked/);

  // A reply whose thread another member has already removed still arrives (it would stall them otherwise)…
  const withReply = copy(doc);
  nc.writeReply(withReply, VAULT, bob, { id: id(), file: FILE, to: thread.id, text: 'late', by: 'Bob' });
  const lone = new Y.Doc();
  Y.applyUpdate(lone, Y.encodeStateAsUpdate(withReply));
  lone.getMap('comments').delete(thread.id);
  assert.equal(nc.readComments(lone, VAULT).length, 0, '…and shows under no thread');
  assert.throws(() => nc.writeReply(lone, VAULT, bob, { id: id(), file: FILE, to: thread.id, text: 'x', by: 'Bob' }), /gone/);
});

test('a comment needs text, a selection and room; a checkpoint keeps the lot', () => {
  const doc = new Y.Doc(), alice = device();
  assert.throws(() => nc.writeThread(doc, VAULT, alice, { id: id(), file: FILE, anchor, quote: 'q', text: '   ', by: 'A' }), /Write a comment first/);
  assert.throws(() => nc.writeThread(doc, VAULT, alice, { id: id(), file: FILE, anchor: { s: 1 }, quote: 'q', text: 'x', by: 'A' }), /Select some text/);
  assert.throws(() => nc.writeThread(doc, VAULT, alice, { id: id(), file: 'nope', anchor, quote: 'q', text: 'x', by: 'A' }), /Invalid comment/);
  start(doc, alice);
  const next = new Y.Doc();
  nc.copyComments(doc, next);
  assert.equal(nc.readComments(next, VAULT).length, 1);
});
