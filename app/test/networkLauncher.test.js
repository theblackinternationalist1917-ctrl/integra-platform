'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerNetworkLauncher } = require('../src/main/networks/launcher');
const { Networks } = require('../src/main/networks/service');
const { leaveMembership } = require('../src/main/networks/membership');
function fixture(response = 0, creator = false) {
  const handlers = new Map(), calls = [], id = 'a'.repeat(32);
  const entry = { name: 'Research network', root: '/app/networks/research' };
  const networks = { entries: async () => [[id, entry]], list: async () => [{ id, name: entry.name }],
    service: { registry: { read: async () => ({ alias: 'Alice' }) }, live: () => ({ permissions: { isCreator: creator } }) },
    join: async input => { calls.push(['join', input]); return id; } };
  registerNetworkLauncher({ handle: (name, fn) => handlers.set(name, fn), networks,
    open: selected => calls.push(['open', selected]), leave: async selected => calls.push(['leave', selected]),
    dialog: { showMessageBox: async (_window, options) => { calls.push(['confirm', options]); return { response }; } }, getLauncher: () => ({ launcher: true }) });
  return { handlers, calls, id };
}
test('launcher lists memberships and opens the selected network without opening a vault', async () => {
  const f = fixture(); const state = await f.handlers.get('launcher:networks')();
  assert.equal(state.alias, 'Alice'); assert.equal(state.networks.length, 1);
  await f.handlers.get('launcher:networkOpen')(f.id);
  assert.deepEqual(f.calls, [['open', f.id]]);
  await assert.rejects(f.handlers.get('launcher:networkOpen')('b'.repeat(32)), /Join this network first/);
});
test('joining from the launcher opens the joined network, preserving the supplied invite and identity', async () => {
  const f = fixture(), input = { invite: 'network-invite', alias: 'Member' };
  assert.deepEqual(await f.handlers.get('launcher:networkJoin')(input), { id: f.id });
  assert.deepEqual(f.calls, [['join', input], ['open', f.id]]);
});
test('leaving defaults to cancellation and only confirmed membership is removed', async () => {
  const cancel = fixture(0);
  assert.deepEqual(await cancel.handlers.get('launcher:networkLeave')(cancel.id), { left: false });
  assert.equal(cancel.calls.some(([name]) => name === 'leave'), false);
  const yes = fixture(1, true);
  assert.deepEqual(await yes.handlers.get('launcher:networkLeave')(yes.id), { left: true });
  assert.deepEqual(yes.calls.at(-1), ['leave', yes.id]);
  const details = yes.calls.find(([name]) => name === 'confirm')[1];
  assert.equal(details.defaultId, 0); assert.equal(details.cancelId, 0);
  assert.match(details.detail, /creator key/); assert.match(details.detail, /other networks are kept/);
});
test('network leave hands off and forgets only that membership, with no writes for unknown networks', async () => {
  const id = 'a'.repeat(32), calls = [];
  const service = { registry: { read: async () => ({ vaults: { [id]: { root: '/app/networks/research', name: 'Research' }, solo: { root: '/documents/solo' } } }) },
    handoff: async key => calls.push(['handoff', key]), leave: async key => calls.push(['leave', key]) };
  const networks = new Networks({ service, ready: Promise.resolve(), dataDir: '/app/networks' });
  await assert.rejects(networks.leave('b'.repeat(32)), /not a member/); assert.deepEqual(calls, []);
  await networks.leave(id); assert.deepEqual(calls, [['handoff', id], ['leave', id]]);
});

test('joining a network requires a real invite code before membership or folders are touched', async () => {
  let joins = 0, reads = 0;
  const networks = new Networks({ dataDir: '/app/networks', ready: Promise.resolve(), service: {
    join: async () => { joins++; }, registry: { read: async () => { reads++; return { vaults: {} }; } },
  } });
  for (const invite of ['', 'Research network', 'https://example.com/network', 'integra-network:v1:invalid']) {
    await assert.rejects(networks.join({ invite, alias: 'Member' }));
  }
  assert.equal(joins, 0); assert.equal(reads, 0);
});
test('a default-network workspace can be left individually, including when paused', async () => {
  const id = 'a'.repeat(32), other = 'b'.repeat(32), calls = [];
  const networks = { entries: async () => [[id, { name: 'Old notes' }], [other, { name: 'Other notes' }]],
    list: async () => [{ id: 'default', collection: true, workspaces: [{ id, name: 'Old notes', paused: 'Folder missing' }, { id: other, name: 'Other notes' }] }],
    service: { live: () => null } };
  let response = 0;
  const options = { networks, id, workspaceOnly: true, window: {}, leave: async key => calls.push(key),
    dialog: { showMessageBox: async (_w, detail) => { assert.equal(detail.buttons[1], 'Leave workspace'); assert.match(detail.message, /Old notes/); return { response }; } } };
  assert.deepEqual(await leaveMembership(options), { left: false }); assert.deepEqual(calls, []);
  response = 1; assert.deepEqual(await leaveMembership(options), { left: true }); assert.deepEqual(calls, [id]);
  await assert.rejects(leaveMembership({ ...options, id: 'default' }), /not a member/);
  assert.deepEqual(calls, [id], 'leaving a group never removes all legacy workspace memberships');
});
