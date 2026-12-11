'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PermissionRuntime } = require('../src/main/collab/permissionRuntime');

// The shared-vault state accept a checkpoint against: what acceptBase reads and calls.
const runtime = ({ ready, activeHash = null, waiting = false }) => {
  const kicks = [], resolved = [];
  const self = {
    permissions: { allowedBase: () => true, ready, hash: 'policy' }, activeHash,
    checkpoints: { put: async () => {} }, waiters: new Map(waiting ? [['cp', { resolve: (b) => resolved.push(b) }]] : []),
    shared: { peers: new Set() }, kick: () => kicks.push(true),
  };
  return { self, kicks, resolved };
};

test('a checkpoint that arrives after activation stopped waiting starts activation again', async () => {
  const late = runtime({ ready: false });
  assert.equal(await PermissionRuntime.prototype.acceptBase.call(late.self, 'cp', Buffer.from('x')), true);
  assert.equal(late.kicks.length, 1);

  const awaited = runtime({ ready: false, waiting: true }); // activation is still waiting: it continues itself
  await PermissionRuntime.prototype.acceptBase.call(awaited.self, 'cp', Buffer.from('x'));
  assert.equal(awaited.resolved.length, 1);
  assert.equal(awaited.kicks.length, 0);

  const active = runtime({ ready: true, activeHash: 'policy' }); // already active on this policy
  await PermissionRuntime.prototype.acceptBase.call(active.self, 'cp', Buffer.from('x'));
  assert.equal(active.kicks.length, 0);
});

test('a local change made while permissions are not ready waits for activation instead of being dropped', () => {
  const current = {}, older = {}, replayed = [];
  const self = { permissions: { ready: false, busy: false }, evidence: {}, closed: false, shared: { docs: current } };
  const local = (docs) => PermissionRuntime.prototype.localEvent.call(self, 'index', new Uint8Array([1]), null, docs);
  local(current); local(older); // the older generation's change goes with its documents
  PermissionRuntime.prototype.localEvent.call(self, 'index', new Uint8Array([2]), { authenticated: true }, current); // a peer's: not ours to send
  assert.equal(self.bootUpdates.length, 1);
  self.localEvent = (id, update, origin, source) => replayed.push([id, [...update], source]);
  self.bootUpdates.push(['index', Buffer.from([3]), null, older]);
  PermissionRuntime.prototype.flushBootUpdates.call(self);
  assert.deepEqual(replayed, [['index', [1], current]]);
  assert.deepEqual(self.bootUpdates, []);
});

test('a failed activation tries again, later each time, until the vault closes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const self = { closed: false, permissions: { hash: 'policy', ready: false }, attempts: 0,
    shared: { disabled: false, emit: () => {} },
    activate: async () => { self.attempts++; throw new Error('A member must come online to provide the verified permission checkpoint'); } };
  self.kick = () => PermissionRuntime.prototype.kick.call(self);
  const settle = () => new Promise(setImmediate);
  self.kick(); await settle();
  assert.equal(self.attempts, 1);
  t.mock.timers.tick(4999); await settle(); assert.equal(self.attempts, 1);
  t.mock.timers.tick(1); await settle(); assert.equal(self.attempts, 2);
  t.mock.timers.tick(9999); await settle(); assert.equal(self.attempts, 2); // then 10 s
  t.mock.timers.tick(1); await settle(); assert.equal(self.attempts, 3);
  self.closed = true; t.mock.timers.tick(60000); await settle();
  assert.equal(self.attempts, 3);
});
