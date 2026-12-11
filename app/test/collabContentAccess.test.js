'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { room, until } = require('./collabRoom');
const { access, assertAccess } = require('../src/main/collab/contentAccess');
const { Vault } = require('../src/main/vault');
const { installContentGate } = require('../src/main/contentGate');
const { makeContinuation, newIncidentId } = require('../src/main/collab/discontinuity');

test('ordinary creator absence and healthy offline notes remain accessible', async t => {
  const r = await room(t), a = await r.member('creator', { 'Plan.md': 'kept' });
  assert.equal(access(a).blocked, false); assert.doesNotThrow(() => assertAccess(a));
});

test('verified conflict gates disk and cached IPC content but keeps navigation and recovery open', async t => {
  const r = await room(t), a = await r.member('creator', { 'Plan.md': 'kept' });
  const ui = new Vault(); await ui.open(a.root); ui.readPermission = () => access(a); t.after(() => ui.close());
  const cut = a.permissions.cut;
  const first = a.permissions.make({ locked: true, readOnly: [], cut });
  const second = a.permissions.make({ locked: false, readOnly: [], cut });
  await a.permissions.accept(first); await a.permissions.accept(second);
  assert.equal(access(a).blocked, true);
  await assert.rejects(ui.read('Plan.md'), /needs to reconnect/);
  await assert.rejects(ui.tree(), /needs to reconnect/);
  const handlers = new Map(), ipc = { handle: (name, fn) => handlers.set(name, fn) };
  installContentGate(ipc, ui);
  for (const channel of ['vault:search', 'pdf:read', 'assistant:turn', 'vault:open', 'collab:recoveryState']) ipc.handle(channel, async () => 'cached content');
  for (const channel of ['vault:search', 'pdf:read', 'assistant:turn']) await assert.rejects(handlers.get(channel)(), /needs to reconnect/);
  assert.equal(await handlers.get('vault:open')(), 'cached content');
  assert.equal(await handlers.get('collab:recoveryState')(), 'cached content');
  const record = makeContinuation({ shared: a, incident: newIncidentId(), packet: { roles: a.permissions.roles, heads: [first.heads[0]] } });
  await a.adoptContinuation(record); await until(() => a.permissions.ready);
  assert.equal(access(a).blocked, false);
  assert.equal((await ui.read('Plan.md')).content, 'kept');
  await a.acknowledgingAccess;
});

test('an in-flight cached result is rejected when recovery starts before it returns', async () => {
  let blocked = false, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const handlers = new Map(), ipc = { handle: (name, fn) => handlers.set(name, fn) };
  const vault = { root: '/fixture', generation: 1, assertReadable() { if (blocked) throw new Error('needs to reconnect'); } };
  installContentGate(ipc, vault); ipc.handle('vault:search', async () => { await waiting; return ['private']; });
  const result = handlers.get('vault:search')(); blocked = true; release();
  await assert.rejects(result, /needs to reconnect/);
});

test('a recovered member needs the verified creator link; a socket or another member is insufficient', () => {
  const creator = 'a'.repeat(64), shared = { permissions: { ready: true, roles: { creator }, conflicted: false },
    continuation: 1, recoveryRecord: {}, accessAcknowledged: 0, peers: new Set(), incident: null };
  assert.equal(access(shared).blocked, true);
  const p = { authed: true, device: 'b'.repeat(64), cont: 1, policy: { ready: true } }; shared.peers.add(p);
  assert.equal(access(shared).blocked, true);
  p.device = creator; p.policy.ready = false; assert.equal(access(shared).blocked, true);
  // Durable acknowledgement permits subsequent healthy offline use without a permanent online rule.
  shared.accessAcknowledged = 1; shared.recoveryHeld = false; assert.equal(access(shared).blocked, false);
});

test('missing-baseline recovery requires local absence and affirmative reports from every live provider', () => {
  const { diagnose } = require('../src/main/collab/discontinuity');
  const hash = 'c'.repeat(64), policy = 'd'.repeat(64);
  let missing = true;
  const shared = { permissions: { ready: false, hash: policy, cut: { index: { hash }, docs: {} } },
    peers: new Set([{ device: 'a', authed: true }, { device: 'b', authed: true }]),
    runtime: { awaiting: () => missing }, reunionReports: new Map([['a', { policy, lacks: [hash] }]]) };
  assert.equal(diagnose(shared).verified, false, 'a silent provider may still have the bytes');
  shared.reunionReports.set('b', { policy, lacks: [hash] });
  assert.equal(diagnose(shared).kind, 'missing-baseline');
  missing = false; assert.equal(diagnose(shared).verified, false, 'local availability wins');
  missing = true; shared.peers.clear(); assert.equal(diagnose(shared).verified, false, 'ordinary offline state stays waiting');
});
