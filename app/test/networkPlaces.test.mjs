import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedNotes, published, shelved, linked, counts, find, ago, PAGES } from '../src/renderer/js/networkPlaces.js';

const tree = [
  { kind: 'dir', name: '.integra', path: '.integra', children: [{ kind: 'file', name: 'Hidden.md', path: '.integra/Hidden.md', mtimeMs: 9 }] },
  { kind: 'dir', name: 'Sites.atlas', path: 'Sites.atlas', children: [{ kind: 'file', name: 'Layer.md', path: 'Sites.atlas/Layer.md', mtimeMs: 9 }] },
  { kind: 'dir', name: 'Surveys', path: 'Surveys', children: [{ kind: 'file', name: 'West bank.md', path: 'Surveys/West bank.md', mtimeMs: 5 }] },
  { kind: 'file', name: 'Meeting notes.md', path: 'Meeting notes.md', mtimeMs: 7 },
  { kind: 'file', name: 'Paper.pdf', path: 'Paper.pdf', mtimeMs: 8 },
];
const state = { members: [{ name: 'Alice' }, { name: 'Bao' }], resources: [
  { id: 'a', kind: 'work', title: 'River field notes', body: '', files: [{ path: 'Field.md' }], updatedAt: 2 },
  { id: 'b', kind: 'core', title: 'Field handbook', body: 'How we record', files: [], updatedAt: 3 },
  { id: 'c', kind: 'vault', title: 'Linked team', body: '', files: [], updatedAt: 1 },
  { id: 'd', kind: 'work', title: 'Older note', body: '', files: [], updatedAt: 1 },
] };

test('shared notes are the workspace notes, newest first, without hidden or atlas folders', () => {
  assert.deepEqual(sharedNotes(tree), [
    { path: 'Meeting notes.md', name: 'Meeting notes', folder: '', mtimeMs: 7 },
    { path: 'Surveys/West bank.md', name: 'West bank', folder: 'Surveys', mtimeMs: 5 },
  ]);
});

test('every item belongs to exactly one place', () => {
  assert.deepEqual(published(state).map(r => r.id), ['a', 'd']);
  assert.deepEqual(shelved(state).map(r => r.id), ['b']);
  assert.deepEqual(linked(state).map(r => r.id), ['c']);
  assert.deepEqual(counts(state, sharedNotes(tree)), { shared: 2, published: 2, library: 1, people: 2 });
  assert.deepEqual(PAGES.map(page => page[1]), ['Home', 'Shared', 'Published', 'Library']);
});

test('find looks across notes, items, people and tools', () => {
  const hit = find(state, sharedNotes(tree), 'field');
  assert.deepEqual(hit.items.map(r => r.id), ['b', 'a']);
  assert.deepEqual(find(state, sharedNotes(tree), 'west surveys').notes.map(n => n.name), ['West bank']);
  assert.deepEqual(find(state, [], 'bao').people.map(m => m.name), ['Bao']);
  assert.deepEqual(find(state, [], 'atlas').tools.map(tool => tool[0]), ['atlas']);
  assert.deepEqual(find(state, [], '  '), { notes: [], items: [], people: [], tools: [] });
});

test('ago is short enough for the end of a row', () => {
  const now = 1_000_000_000_000;
  assert.equal(ago(0, now), '');
  assert.equal(ago(now - 20_000, now), 'now');
  assert.equal(ago(now - 5 * 60_000, now), '5 min');
  assert.equal(ago(now - 3 * 3_600_000, now), '3 h');
  assert.equal(ago(now - 2 * 86_400_000, now), '2 d');
});
