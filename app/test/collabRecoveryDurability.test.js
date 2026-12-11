'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { SharedVault } = require('../src/main/collab/shared');
const recovery = require('../src/main/collab/discontinuity');
const { room, until } = require('./collabRoom');

async function restart(r, old) {
  await old.close(); r.members.splice(r.members.indexOf(old), 1);
  const next = new SharedVault({ ...old, previous: [], sweepMs: 700 });
  next.on('problem', error => { (next.problems ||= []).push(error); });
  r.members.push(next);
  await next.open();
  return next;
}
const choose = a => recovery.makeContinuation({ shared: a, incident: recovery.newIncidentId(), packet: a.permissions.packet() });

for (const boundary of ['before policy install', 'before activation', 'after later permissions']) {
  test(`restart completes recovery ${boundary} without reverting later policy`, async t => {
    const r = await room(t), a = await r.member('alice', { 'Plan.md': 'kept\n' });
    await until(() => a.permissions.ready);
    const record = choose(a);
    if (boundary === 'before policy install') {
      const install = a.permissions.install.bind(a.permissions);
      a.permissions.install = async () => { throw new Error('simulated crash'); };
      await assert.rejects(a.adoptContinuation(record), /simulated crash/);
      a.permissions.install = install;
    } else {
      if (boundary === 'before activation') a.runtime.kick = () => {};
      await a.adoptContinuation(record);
      if (boundary === 'after later permissions') {
        await until(() => a.permissions.ready);
        await a.changePermissions({ memberPins: true });
      }
    }
    const expectedHash = boundary === 'after later permissions' ? a.permissions.hash : null;
    const next = await restart(r, a);
    await until(() => next.permissions.ready, 10000);
    assert.equal(next.continuation, 1);
    assert.equal(next.permissions.continuation, 1);
    assert.equal(await fs.readFile(path.join(next.root, 'Plan.md'), 'utf8'), 'kept\n');
    if (expectedHash) assert.equal(next.permissions.hash, expectedHash, 'restart preserves a later accepted policy');
    assert.equal((await next.adoptContinuation(record)).already, true);
  });
}

test('conflicting signed recovery remains frozen after restart', async t => {
  const r = await room(t), a = await r.member('alice', { 'Plan.md': 'kept\n' });
  await until(() => a.permissions.ready);
  const first = choose(a); await a.adoptContinuation(first);
  await until(() => a.permissions.ready);
  await a.changePermissions({ memberPins: true });
  const other = recovery.makeContinuation({ shared: a, incident: first.incident, cont: 1, packet: a.permissions.packet() });
  await assert.rejects(a.onRecoveryRecord(Buffer.from(JSON.stringify(other))).then(() => {
    if (a.continuationConflict) throw new Error(a.continuationConflict);
  }), /Two different continuations/);
  const next = await restart(r, a);
  assert.equal(next.permissions.ready, false);
  assert.equal(next.continuity().kind, 'conflict');
  assert.equal(next.continuation, 1);
});

test('retired policies and their descendants stay refused across restart', async t => {
  const r = await room(t), a = await r.member('alice', { 'Plan.md': 'kept\n' });
  await until(() => a.permissions.ready);
  const selected = a.permissions.packet();
  const retired = a.permissions.make({ locked: false, readOnly: [], memberPins: true, cut: a.permissions.cut });
  await a.permissions.accept(retired);
  const descendant = a.permissions.make({ locked: true, readOnly: [], cut: a.permissions.cut });
  const { policyId } = require('../src/main/collab/permissions');
  const record = recovery.makeContinuation({ shared: a, incident: recovery.newIncidentId(), packet: selected,
    retired: retired.heads.map(policyId) });
  await a.adoptContinuation(record);
  await until(() => a.permissions.ready);
  const next = await restart(r, a);
  await until(() => next.permissions.ready);
  const hash = next.permissions.hash;
  assert.equal(await next.permissions.accept(retired), false);
  assert.equal(await next.permissions.accept(descendant), false);
  assert.equal(next.permissions.hash, hash);
  assert.equal(next.permissions.heads.size, 1);
});

test('retry finishes a recovery intent whose policy installation failed', async t => {
  const r = await room(t), a = await r.member('alice', { 'Plan.md': 'kept\n' });
  await until(() => a.permissions.ready);
  const record = choose(a), install = a.permissions.install.bind(a.permissions);
  a.permissions.install = async () => { throw new Error('simulated install failure'); };
  await assert.rejects(a.adoptContinuation(record), /simulated install failure/);
  a.permissions.install = install;
  await a.adoptContinuation(record);
  await until(() => a.permissions.ready);
  assert.equal(a.permissions.continuation, 1);
});
