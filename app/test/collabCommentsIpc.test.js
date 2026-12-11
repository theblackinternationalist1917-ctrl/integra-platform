'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const { registerCommentsIpc } = require('../src/main/collabCommentsIpc');
const FILE = 'cd'.repeat(16);
const anchor = { s: { type: null, tname: 'body', item: null, assoc: 0 }, e: { type: null, tname: 'body', item: null, assoc: -1 }, o: 3 };
function fixture(change) {
  const handlers = new Map();
  const shared = { id: 'ab'.repeat(16), device: keys.newSigningPair(), docs: { index: new Y.Doc() },
    permissions: { ready: true, busy: false, locked: false, isAdmin: () => true },
    roster: { entry: () => ({ member: { alias: 'Alice' } }), removed: new Set() } };
  let active = shared;
  registerCommentsIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    current: async () => ({ shared: active }), getWindow: () => null, showing: () => true,
    service: { registry: { read: async () => { change?.(shared, next => { active = next; }); return { alias: 'Alice' }; } } } });
  return { shared, add: () => handlers.get('collab:commentAdd')(null, FILE, anchor, 'quote', 'comment') };
}
test('a lock arriving while the author is loaded prevents a local comment mutation', async () => {
  const f = fixture(shared => { shared.permissions.locked = true; });
  await assert.rejects(f.add(), /locked/);
  assert.equal(f.shared.docs.index.getMap('comments').size, 0);
});
test('switching vaults during comment author lookup does not write to the old vault', async () => {
  const f = fixture((shared, switchTo) => { switchTo({ ...shared, id: 'ef'.repeat(16) }); });
  await assert.rejects(f.add(), /Vault changed/);
  assert.equal(f.shared.docs.index.getMap('comments').size, 0);
});
