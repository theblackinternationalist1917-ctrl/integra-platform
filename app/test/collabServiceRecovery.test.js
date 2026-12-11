'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs/promises');
const { CollabService } = require('../src/main/collab/service');
const recovery = require('../src/main/collab/discontinuity');
const { registerContinuityIpc } = require('../src/main/collabContinuityIpc');
const path = require('node:path');
const { room, connect, until } = require('./collabRoom');

function serviceFor(shared) {
  const service = new EventEmitter();
  service.open = new Map([[shared.id, { shared }]]); service.paused = new Map();
  service.registry = { read: async () => ({ vaults: { [shared.id]: { root: shared.root } } }), problem: async () => null };
  for (const name of ['recoveryState', 'recoveryCapture', 'recoveryChoose']) service[name] = CollabService.prototype[name];
  const handlers = new Map();
  registerContinuityIpc({ ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, service, ready: Promise.resolve() });
  service.request = (name, ...args) => handlers.get(`collab:${name}`)({}, ...args);
  return service;
}
async function fork(t) {
  const r = await room(t), a = await r.member('creator', { 'Plan.md': 'kept\n' });
  const b = await r.member('member', {}, { creator: false });
  const ab = connect(a, b);
  await until(() => a.permissions.ready && b.permissions.ready);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => a.permissions.ready && b.permissions.ready && a.permissions.hash === b.permissions.hash);
  ab.close(); await Promise.all([ab.pa.chain, ab.pb.chain]);
  await a.changePermissions({ readOnly: [] }); await b.changePermissions({ memberPins: true });
  connect(a, b); await until(() => a.permissions.conflicted && b.permissions.conflicted);
  return { r, a, b, service: serviceFor(a) };
}

test('healthy offline use cannot be opened as a recovery incident', async t => {
  const r = await room(t), a = await r.member('creator', { 'Plan.md': 'kept\n' }), s = serviceFor(a);
  const state = await s.recoveryState(a.id);
  assert.equal(state.verified, false);
  await assert.rejects(s.recoveryCapture(a.id), /has not established a discontinuity/);
  await assert.rejects(fs.access(recovery.incidentFile(a)), { code: 'ENOENT' });
  await assert.rejects(s.recoveryState(a.root), /registered shared vault/);
  await assert.rejects(s.recoveryState('f'.repeat(32)), /not running/);
});

test('creator service captures and selects a verified continuation; an ordinary member cannot select', async t => {
  const { a, b, service } = await fork(t);
  const captured = await service.request('recoveryCapture', a.id);
  assert.equal(captured.verified, true); assert.equal(captured.policies.length, 2);
  assert.ok(captured.candidates.length);
  const member = serviceFor(b), memberState = await member.recoveryState(b.id);
  assert.equal(memberState.canChoose, false); assert.deepEqual(memberState.candidates, []);
  const request = { incident: captured.incident.id, policy: captured.policies[0].id };
  await assert.rejects(member.recoveryChoose(b.id, request), /Only the vault/);
  await service.request('recoveryChoose', a.id, request);
  await until(() => a.permissions.ready && b.permissions.ready && b.continuation === 1);
  assert.equal(a.permissions.heads.size, 1); assert.equal(a.permissions.hash, b.permissions.hash);
  assert.equal((await service.recoveryState(a.id)).incident.state, 'resolved');
  await a.write('Plan.md', 'service recovery works\n');
  await until(async () => await b.read('Plan.md') === 'service recovery works\n');
});

test('stale incident or a missing checkpoint cannot publish a recovery intent', async t => {
  const { a, service } = await fork(t), state = await service.recoveryCapture(a.id);
  const request = { incident: state.incident.id, policy: state.policies[0].id };
  await assert.rejects(service.recoveryChoose(a.id, { ...request, incident: recovery.newIncidentId() }), /no longer open/);
  a.runtime.fetchNamed = async () => { throw new Error('selected copy is unavailable'); };
  await assert.rejects(service.recoveryChoose(a.id, request), /unavailable/);
  assert.equal(a.continuation, 0);
  await assert.rejects(fs.access(recovery.continuationFile(a)), { code: 'ENOENT' });
});

for (const change of ['target removed', 'member revoked', 'epoch changed']) {
test(`a ${change} during checkpoint fetch is rejected before adoption`, async t => {
  const { a, service } = await fork(t), state = await service.recoveryCapture(a.id);
  const fetch = a.runtime.fetchNamed.bind(a.runtime);
  a.runtime.fetchNamed = async hashes => {
    await fetch(hashes);
    if (change === 'target removed') service.open.delete(a.id);
    if (change === 'member revoked') a.disabled = 'removed';
    if (change === 'epoch changed') a.epoch++;
  };
  await assert.rejects(service.recoveryChoose(a.id, { incident: state.incident.id, policy: state.policies[0].id }), /target changed/);
  assert.equal(a.continuation, 0);
  await assert.rejects(fs.access(recovery.continuationFile(a)), { code: 'ENOENT' });
});

}

test('malformed selected checkpoint data is rejected before writing an intent', async t => {
  const { a, service } = await fork(t), state = await service.recoveryCapture(a.id);
  const head = a.permissions.heads.get(state.policies[0].id);
  a.runtime.fetchNamed = async () => {};
  const get = a.runtime.checkpoints.get.bind(a.runtime.checkpoints);
  a.runtime.checkpoints.get = async hash => hash === head.cut.index.hash ? Buffer.alloc(head.cut.index.size, 255) : get(hash);
  await assert.rejects(service.recoveryChoose(a.id, { incident: state.incident.id, policy: state.policies[0].id }));
  a.runtime.checkpoints.get = get;
  assert.equal(a.continuation, 0);
});

test('candidate history is retained separately for each recovery incident', async t => {
  const { a, service } = await fork(t);
  const first = await service.recoveryCapture(a.id);
  const firstDir = recovery.candidateDir(a, first.incident.id);
  const names = await fs.readdir(firstDir);
  const before = await fs.readFile(path.join(firstDir, names[0]));
  await recovery.resolveIncident(a);
  const second = await service.recoveryCapture(a.id);
  assert.notEqual(first.incident.id, second.incident.id);
  assert.ok((await fs.readdir(recovery.candidateDir(a, second.incident.id))).length);
  assert.ok(before.equals(await fs.readFile(path.join(firstDir, names[0]))));
});
