'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const board = require('../src/main/pinboard');
const { registerPins } = require('../src/main/pins');
const target = (kind, id) => `integra://bookmark/${kind}/${encodeURIComponent(id)}`;
function setup(initial = {}, shared = null) {
  let state = structuredClone(initial);
  const handlers = new Map(), vault = { root: '/A', isOpen: true };
  registerPins({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, shared,
    loadState: async () => structuredClone(state), saveState: async next => { state = structuredClone(next); } });
  return { vault, call: (name, ...args) => handlers.get(name)({}, ...args), state: () => state };
}

test('mixed bookmarks survive persistence, naming, folder moves and removal', () => {
  let b = board.readBoard({});
  const keys = ['Note.md', 'Places.atlas', target('board', 'plan:a1'), target('course', 'calculus'), target('shared-course', 'workflow:a1'), target('quicknote', '123abc'), target('news', 'Feeds/Daily.md'), 'https://example.org/article?a=1#reading'];
  for (const path of keys) b = board.edit(b, { op: 'pin', path, title: 'Saved item', on: true }).board;
  assert.deepEqual(board.readBoard(b), b);
  const group = board.edit(b, { op: 'newGroup', path: keys[7], name: '' });
  b = group.board;
  assert.equal(b.own[0].name, '', 'folder names are optional');
  b = board.edit(b, { op: 'move', path: keys[2], into: group.made }).board;
  b = board.edit(b, { op: 'title', path: keys[2], title: 'Research plan' }).board;
  assert.equal(b.own[0].items[0].title, 'Research plan');
  b = board.edit(b, { op: 'renameGroup', group: group.made, name: 'Research' }).board;
  b = board.edit(b, { op: 'renameGroup', group: group.made, name: '' }).board;
  b = board.edit(b, { op: 'pin', path: keys[7], on: false }).board;
  assert.ok(!board.ownPaths(b.own).includes(keys[7]));
  assert.equal(board.ownPaths(b.own).length, 7);
});

test('unsafe destinations are rejected; web destinations are canonicalized', () => {
  for (const path of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'https://user:secret@example.org/', '../escape.md', '/abs.md', 'integra://bookmark/unknown/x', 'integra://bookmark/news/%', 'integra://bookmark/board/%00']) {
    assert.throws(() => board.edit(board.readBoard({}), { op: 'pin', path, on: true }), /Choose/);
  }
  assert.equal(board.cleanTarget('https://EXAMPLE.org'), 'https://example.org/');
});

test('file, atlas, folder and news bookmarks follow moves and Trash; other views do not', () => {
  let b = board.readBoard({ own: ['Projects/Note.md', 'Projects/Map.atlas', 'Projects/', target('news', 'Projects/Daily.md'), target('board', 'Projects'), 'https://example.org/Projects'].map(path => ({ path })) });
  b = board.follow(b, 'Projects', 'Archive');
  assert.deepEqual(board.ownPaths(b.own), ['Archive/Note.md', 'Archive/Map.atlas', 'Archive/', target('news', 'Archive/Daily.md'), target('board', 'Projects'), 'https://example.org/Projects']);
  b = board.drop(b, 'Archive');
  assert.deepEqual(board.ownPaths(b.own), [target('board', 'Projects'), 'https://example.org/Projects']);
});

test('legacy personal and general pins migrate once, keeping order, names, duplicates and other vaults safe', async () => {
  const fixture = setup({ pins: { '/A': ['Old.md', 'New.md'], '/B': ['Other.md'] }, generalPins: { '/A': ['General.md', 'New.md'] } });
  const b = await fixture.call('pins:bookmarks');
  assert.deepEqual(b.own.slice(0, 2).map(n => n.path), ['New.md', 'Old.md']);
  assert.deepEqual(b.own[2].items.map(n => n.path), ['General.md']);
  assert.deepEqual(fixture.state().pins['/B'], ['Other.md']);
  for (const path of board.ownPaths(b.own)) await fixture.call('pins:edit', { op: 'pin', path, on: false });
  await fixture.call('pins:edit', { op: 'ungroup', group: b.own[2].group });
  assert.deepEqual((await fixture.call('pins:bookmarks')).own, [], 'removed legacy bookmarks never reappear');
  assert.equal(fixture.state().pinboard['/A'].bookmarks, true);
});

test('shared pins import personally without publishing; removing them stays personal', async () => {
  const shared = { read: async () => ({ pins: [{ path: 'Team.md' }], name: 'Team', canPin: false }), set: () => { throw new Error('Must not publish'); } };
  const fixture = setup({}, shared);
  const b = await fixture.call('pins:bookmarks');
  assert.equal(b.own[0].name, 'Team');
  assert.equal(b.own[0].items[0].path, 'Team.md');
  await fixture.call('pins:edit', { op: 'pin', path: 'Team.md', on: false });
  assert.deepEqual(board.ownPaths((await fixture.call('pins:bookmarks')).own), []);
});

test('a bookmark edit from a previously open vault is refused', async () => {
  const fixture = setup();
  const b = await fixture.call('pins:bookmarks');
  fixture.vault.root = '/B';
  await assert.rejects(fixture.call('pins:edit', { op: 'pin', path: 'Secret.md', on: true, vaultRoot: b.vaultRoot }), /vault changed/);
  assert.deepEqual((await fixture.call('pins:bookmarks')).own, []);
});

test('migration at the legacy folder limit retains all General Pins', async () => {
  const own = Array.from({ length: 100 }, (_, i) => ({ group: i.toString(16).padStart(12, '0'), name: '', items: [] }));
  const fixture = setup({ pinboard: { '/A': { own, general: ['Keep.md'] } } });
  assert.ok(board.ownPaths((await fixture.call('pins:bookmarks')).own).includes('Keep.md'));
});

test('switching vaults while shared legacy bookmarks load never imports them into the next vault', async () => {
  let release;
  const shared = { read: () => new Promise(resolve => { release = resolve; }) };
  const fixture = setup({}, shared);
  const reading = fixture.call('pins:bookmarks');
  while (!release) await new Promise(resolve => setImmediate(resolve));
  fixture.vault.root = '/B';
  release({ pins: [{ path: 'Private.md' }] });
  await assert.rejects(reading, /vault changed/);
  assert.equal(fixture.state().pinboard?.['/B'], undefined);
});
