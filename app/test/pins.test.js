'use strict';
/* Pinned notes (src/main/pins.js): own pins and a local vault's General Pins, per vault, following renames and moves. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerPins } = require('../src/main/pins');

function setup(shared = null, initial = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  let state = structuredClone(initial);
  const vault = { isOpen: true, root: '/vaults/A' };
  const pins = registerPins({ ipcMain, vault, shared, loadState: async () => structuredClone(state), saveState: async (s) => { state = structuredClone(s); } });
  const call = (name, ...args) => handlers.get(name)({}, ...args);
  return { pins, call, vault, state: () => state };
}

test('pins are kept per vault, newest on top, once each', async () => {
  const { call, vault, state } = setup();
  await call('pins:set', 'a.md', true);
  await call('pins:set', 'Folder/b.md', true);
  assert.deepEqual((await call('pins:set', 'a.md', true)).map((n) => n.path), ['Folder/b.md', 'a.md']);
  assert.deepEqual(await call('pins:list'), ['a.md', 'Folder/b.md'], 'the flat list: most recently pinned last');
  vault.root = '/vaults/B';
  assert.deepEqual((await call('pins:board')).own, [], 'another vault has its own');
  vault.root = '/vaults/A';
  assert.deepEqual(await call('pins:set', 'Folder/b.md', false), [{ path: 'a.md', title: '' }]);
  assert.deepEqual(state().pinboard['/vaults/A'].own, [{ path: 'a.md', title: '' }]);
  await assert.rejects(async () => call('pins:set', '../outside.md', true), /Choose a note/);
});

test('the flat lists kept before groups are read once into the board, and dropped', async () => {
  const { call, state } = setup(null, { pins: { '/vaults/A': ['old.md', 'newer.md'], '/vaults/B': ['b.md'] }, generalPins: { '/vaults/A': ['g.md'] } });
  const { own, general } = await call('pins:board');
  assert.deepEqual(own.map((n) => n.path), ['newer.md', 'old.md']);
  assert.deepEqual(general.pins.map((p) => p.path), ['g.md']);
  assert.equal(state().pins['/vaults/A'], undefined);
  assert.deepEqual(state().pins['/vaults/B'], ['b.md'], 'other vaults wait until they are opened');
});

test('a pin follows a rename, a move of a folder above it, and goes with the Trash — in its group', async () => {
  const { pins, call } = setup();
  await call('pins:set', 'Old.md', true);
  await call('pins:set', 'Projects/Plan.md', true);
  const { made } = await call('pins:edit', { op: 'newGroup', path: 'Projects/Plan.md', name: 'Work' });
  await pins.moved('Old.md', 'New.md');
  await pins.moved('Projects', 'Archive/Projects');
  const { own } = await call('pins:board');
  assert.deepEqual(own, [{ group: made, name: 'Work', open: true, items: [{ path: 'Archive/Projects/Plan.md', title: '' }] }, { path: 'New.md', title: '' }]);
  await pins.removed('Archive');
  assert.deepEqual((await call('pins:board')).own, [{ group: made, name: 'Work', open: true, items: [] }, { path: 'New.md', title: '' }], 'the group stays, empty');
  await assert.rejects(async () => call('pins:edit', { op: 'generalName', name: 'x' }), /Unknown/, 'the window names General Pins through its own call');
});

test('a local vault keeps its own General Pins beside its own pins, named as one likes', async () => {
  const { pins, call } = setup();
  await call('pins:set', 'Mine.md', true);
  const after = await call('pins:setGeneral', 'Team/Plan.md', true);
  assert.deepEqual(after, { shared: false, name: '', pins: [{ path: 'Team/Plan.md', by: '', at: 0 }], canPin: true, canUnpin: true, canRename: true, blocked: '' });
  assert.deepEqual(await call('pins:list'), ['Mine.md'], 'the two lists are separate');
  await pins.moved('Team', 'Archive/Team');
  assert.deepEqual((await call('pins:general')).pins.map((p) => p.path), ['Archive/Team/Plan.md']);
  assert.equal((await call('pins:nameGeneral', '  Reading   list ')).name, 'Reading list');
  assert.deepEqual((await call('pins:setGeneral', 'Archive/Team/Plan.md', false)).pins, []);
});

test('a vault once shared takes its local General Pins into the shared vault, once each', async () => {
  let isShared = false, ready = false;
  const index = [];
  const shared = {
    read: async () => (isShared ? { pins: index.map((path) => ({ path, by: 'Alice', at: 1 })), canPin: true, canUnpin: true, blocked: ready ? '' : 'Wait a moment' } : null),
    set: async (path, on) => {
      if (!isShared) return null;
      if (path === 'Late.md') throw new Error('This note has not reached the shared vault yet');
      if (on) index.push(path);
      return shared.read();
    },
    rename: async () => null,
  };
  const { call, state } = setup(shared);
  await call('pins:setGeneral', 'Agenda.md', true);
  await call('pins:setGeneral', 'Minutes.md', true);
  await call('pins:setGeneral', 'Late.md', true);
  isShared = true;
  assert.deepEqual((await call('pins:general')).pins, [], 'not before its permissions are ready');
  ready = true;
  const now = await call('pins:general');
  assert.equal(now.shared, true);
  assert.deepEqual(index, ['Agenda.md', 'Minutes.md'], 'oldest first, so the order holds');
  assert.deepEqual(state().pinboard['/vaults/A'].general, ['Late.md'], 'one that has not arrived yet waits for the next read');
  await call('pins:general');
  assert.deepEqual(index, ['Agenda.md', 'Minutes.md'], 'carried once');
});
