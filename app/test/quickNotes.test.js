'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { QuickNotes } = require('../src/main/quickNotes');
const { Vault } = require('../src/main/vault');

async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-quick-notes-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const vault = { isOpen: true, root: '/vault/a', generation: 1 };
  return { base, vault, notes: new QuickNotes(base, vault) };
}
const texts = (out) => out.notes.map((n) => n.text);

test('quick notes are written, edited, kept in your order, and sorted on request', async (t) => {
  const { base, vault, notes } = await setup(t);
  const a = await notes.save(null, 'banana bread');
  const b = await notes.save(null, 'apple pie');
  const c = await notes.save(null, 'cherry tart');
  assert.deepEqual(texts(c), ['cherry tart', 'apple pie', 'banana bread'], 'new notes at the top');
  await notes.save(a.id, 'banana bread, twice');
  assert.deepEqual(texts(await notes.sortBy('edited')), ['banana bread, twice', 'cherry tart', 'apple pie']);
  assert.deepEqual(texts(await notes.sortBy('title')), ['apple pie', 'banana bread, twice', 'cherry tart']);
  assert.deepEqual(texts(await notes.sortBy('oldest')), ['banana bread, twice', 'apple pie', 'cherry tart']);
  // Your order starts from what is shown, and dragging sets it.
  assert.deepEqual(texts(await notes.sortBy('custom')), ['banana bread, twice', 'apple pie', 'cherry tart']);
  const dragged = await notes.arrange([c.id, a.id, b.id]);
  assert.equal(dragged.sort, 'custom');
  assert.deepEqual(texts(dragged), ['cherry tart', 'banana bread, twice', 'apple pie']);
  assert.deepEqual(texts(await notes.remove(b.id)), ['cherry tart', 'banana bread, twice']);
  // Kept per vault, and read back by a fresh store.
  assert.deepEqual(texts(await new QuickNotes(base, vault).list()), ['cherry tart', 'banana bread, twice']);
  vault.root = '/vault/b'; vault.generation = 2;
  assert.deepEqual(texts(await notes.list()), [], 'another vault has its own');
});

test('quick notes refuse what they cannot hold, and need an open vault', async (t) => {
  const { notes, vault } = await setup(t);
  await assert.rejects(notes.save(null, 'x'.repeat(20001)), /at most/);
  await assert.rejects(notes.sortBy('random'), /Unknown order/);
  vault.isOpen = false;
  await assert.rejects(notes.list(), /Open a vault/);
});

test('atlas pins belong to one quick note and survive text edits and reopening', async (t) => {
  const { base } = await setup(t);
  const vault = new Vault();
  vault.root = base;
  vault.realRoot = await fs.realpath(base);
  const notes = new QuickNotes(base, vault);
  const pin = { path: 'Maps/Field sites.atlas', at: [-73.99, 40.73] };
  const { id } = await notes.save(null, 'Site visit', pin);
  await notes.save(id, 'Site visit, updated');
  await notes.save(null, 'A regular note');
  const reopened = new QuickNotes(base, vault);
  const { notes: [regular, pinned] } = await reopened.list();
  assert.equal(regular.pin, undefined);
  assert.deepEqual(pinned.pin, pin);
  assert.equal(pinned.text, 'Site visit, updated');
  await assert.rejects(notes.save(null, 'Bad position', { ...pin, at: [181, 0] }), /Invalid atlas pin/);
  await assert.rejects(notes.save(null, 'Outside', { ...pin, path: '../Other.atlas' }));
  assert.deepEqual(texts(await reopened.remove(id)), ['A regular note']);
});

test('a renamed note is followed by the wikilinks in quick notes, keeping labels, anchors and edit times', async (t) => {
  const { notes } = await setup(t);
  const made = await notes.save(null, '- [[Venue]]\n- [[Venue#Costs|the costs]]\n- ![[venue]]\n- [[Venues]]\n- [[Other (old).x]]');
  const before = made.notes[0].updated;
  const out = await notes.relink('Venue', 'Hall');
  assert.equal(out.changed, 1);
  const { notes: [note] } = await notes.list();
  assert.equal(note.text, '- [[Hall]]\n- [[Hall#Costs|the costs]]\n- ![[Hall]]\n- [[Venues]]\n- [[Other (old).x]]');
  assert.equal(note.updated, before);
  assert.equal((await notes.relink('Nothing', 'Else')).changed, 0);
  assert.equal((await notes.relink('Other (old).x', 'New.x')).changed, 1, 'regex characters in the name are literal');
});
