'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { CollabService } = require('../src/main/collab/service');
const { VaultSwarm } = require('../src/main/collab/swarm');
const { runVault } = require('../src/main/collab/serviceLifecycle');
const { room, connect, until, delay } = require('./collabRoom');
const { removeMember } = require('../src/main/collab/removal');
const { moveOn } = require('../src/main/collab/rotationService');
const { makeRotation, readRotation, encodeRotation, rotationId, keyIdentity } = require('../src/main/collab/members');
const keys = require('../src/main/collab/keys');
const gate = () => { let release; const promise = new Promise(r => { release = r; }); return { promise, release }; };

async function fakeNetwork(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-authority-lifecycle-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const active = new Set(), calls = { destroy: 0, closed: 0 };
  t.mock.method(VaultSwarm.prototype, 'start', function () { active.add(this); return this; });
  t.mock.method(VaultSwarm.prototype, 'join', function () {});
  t.mock.method(VaultSwarm.prototype, 'destroy', async function () { active.delete(this); });
  const service = new CollabService({ dataDir: dir, protection: {}, trash() {} }), hold = gate();
  service.secrets.vault = async () => ({ key: Buffer.alloc(32), epoch: 0 });
  service.status = async () => ({ open: service.open.has('vault') });
  const shared = { id: 'vault', dataDir: dir, peers: new Set(), async close() { calls.closed++; } };
  service.open.set('vault', { shared, device: {}, swarm: { async destroy() { calls.destroy++; await hold.promise; } } });
  return { service, active, calls, hold };
}
test('overlapping resyncs share one replacement and shutdown owns every swarm', async t => {
  const { service, active, calls, hold } = await fakeNetwork(t);
  const first = service.resync('vault'), second = service.resync('vault');
  assert.equal(first, second);
  await until(() => calls.destroy === 1); hold.release(); await Promise.all([first, second]);
  assert.equal(active.size, 1); assert.ok(active.has(service.open.get('vault').swarm));
  await service.close(); assert.equal(active.size, 0); assert.equal(calls.closed, 1);
});
test('shutdown drains an active resync and cancels queued restarts', async t => {
  const { service, active, calls, hold } = await fakeNetwork(t);
  const first = service.resync('vault'); await until(() => calls.destroy === 1);
  const pending = service.resume('vault'), rejected = assert.rejects(pending, /quitting/);
  const closing = service.close(); hold.release(); await first; await rejected; await closing;
  assert.equal(active.size, 0); assert.equal(service.open.size, 0); assert.equal(calls.closed, 1);
  await assert.rejects(service.resync('vault'), /quitting/);
});
test('leave waits for resync and prevents a late rotation from reviving a vault', async t => {
  const { service, active, calls, hold } = await fakeNetwork(t);
  service.registry.read = async () => ({ vaults: {} }); service.registry.remove = async () => {};
  service.secrets.deleteVault = async () => {};
  const first = service.resync('vault'); await until(() => calls.destroy === 1);
  const leaving = service.leave('vault');
  const late = runVault(service, 'vault', () => moveOn(service, 'vault', {}));
  hold.release(); await Promise.all([first, leaving, late]);
  assert.equal(active.size, 0); assert.equal(service.open.size, 0); assert.equal(calls.closed, 1);
});
async function creatorService(r, a) {
  let secret = { key: a.key, epoch: a.epoch, adminSecretKey: r.admin.secretKey, cred: a.credential };
  const service = { open: new Map([[r.id, { shared: a, device: a.device, swarm: { join() {} } }]]), paused: new Map(), notices: new Map(), emit() {},
    secrets: { vault: async () => ({ ...secret }), setVault: async (_id, value) => { secret = value; } } };
  service.sameInvite = (id, device) => CollabService.prototype.sameInvite.call(service, id, device);
  return service;
}
test('concurrent removals advance distinct epochs and accumulate revocations', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('bob'), c = await r.member('carol'), d = await r.member('remaining');
  d.on('rotated', change => d.applyRotation(change).catch(e => d.emit('problem', e)));
  for (const [n, member] of [a, b, c, d].entries()) member.announce(['Creator', 'Bob', 'Carol', 'Remaining'][n], n);
  for (const member of [b, c, d]) { const link = connect(a, member); await until(() => link.pa.policy.ready && link.pb.policy.ready); }
  await until(() => a.roster.list().length === 4);
  const service = await creatorService(r, a), hold = gate(), save = a.saveRotation.bind(a); let held = false;
  a.saveRotation = async parsed => { if (!held) { held = true; await hold.promise; } return save(parsed); };
  const one = removeMember(service, r.id, b.device.publicKey.toString('hex')); await until(() => held);
  const two = removeMember(service, r.id, c.device.publicKey.toString('hex'));
  await delay(30); assert.equal((await service.secrets.vault(r.id)).epoch, 0);
  hold.release(); const results = await Promise.all([one, two]);
  assert.deepEqual(results.map(v => v.epoch), [1, 2]);
  assert.equal(a.rotation.record.removed.length, 2);
  assert.equal(a.rotation.record.ancestors.length > 1, true);
  const duplicate = await removeMember(service, r.id, b.device.publicKey.toString('hex'));
  assert.equal(duplicate.epoch, 2);
  connect(a, d); await until(() => d.epoch === 2);
  assert.ok(d.key.equals(a.key)); assert.equal(d.rotation.record.removed.length, 2);
  const link = connect(a, d); await until(() => link.pa.policy.ready && link.pb.policy.ready);
});

test('same-epoch signed forks pause sharing and creator repair preserves both removals', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('bob'), c = await r.member('carol');
  for (const [n, member] of [a, b, c].entries()) member.announce(['Creator', 'Bob', 'Carol'][n], n);
  for (const member of [b, c]) { const link = connect(a, member); await until(() => link.pa.policy.ready && link.pb.policy.ready); }
  const service = await creatorService(r, a), me = a.device.publicKey.toString('hex');
  const create = who => {
    const key = keys.newVaultKey(), raw = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [who.device.publicKey.toString('hex')],
      keep: [me], adminSecretKey: r.admin.secretKey });
    return { key, epoch: 1, parsed: readRotation(encodeRotation(raw), a.adminPublicKey, r.id) };
  };
  const left = create(b), right = create(c);
  await moveOn(service, r.id, left);
  await a.onRotate(encodeRotation(right.parsed));
  assert.equal(a.permissions.ready, false); assert.equal(a.authorityConflict.length, 2);
  const { repairConflict } = require('../src/main/collab/removal'); await repairConflict(service, r.id);
  await until(() => a.permissions.ready);
  assert.equal(a.epoch, 2); assert.equal(a.authorityConflict, null);
  assert.ok(a.rotation.record.ancestors.includes(rotationId(left.parsed)));
  assert.ok(a.rotation.record.ancestors.includes(rotationId(right.parsed)));
  assert.equal(a.rotation.record.removed.length, 2);
  assert.notEqual(a.rotation.record.predecessor, keyIdentity(0, r.key));
});

test('a failed secret write finishes its saved rotation before another removal can sign', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('bob');
  a.announce('Creator', 0); b.announce('Bob', 1);
  const link = connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready && a.roster.list().length === 2);
  const service = await creatorService(r, a), save = service.secrets.setVault; let fail = true;
  service.secrets.setVault = async (...args) => { if (fail) { fail = false; throw new Error('secret write interrupted'); } return save(...args); };
  const device = b.device.publicKey.toString('hex');
  await assert.rejects(removeMember(service, r.id, device), /interrupted/);
  assert.equal(a.epoch, 0);
  const result = await removeMember(service, r.id, device);
  assert.equal(result.epoch, 1); assert.equal(a.epoch, 1);
  assert.ok((await service.secrets.vault(r.id)).key.equals(a.key));
});

test('lineage prevents a later signed record from erasing an earlier removal', async t => {
  const r = await room(t), a = await r.member('creator');
  const me = a.device.publicKey.toString('hex'), removed = 'ab'.repeat(32);
  const key = keys.newVaultKey(), first = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [removed], keep: [me], adminSecretKey: r.admin.secretKey });
  const parsed = readRotation(encodeRotation(first), a.adminPublicKey, r.id); await a.applyRotation({ key, epoch: 1, parsed });
  const next = makeRotation({ vaultId: r.id, epoch: 2, key: keys.newVaultKey(), removed: [], keep: [me],
    predecessor: rotationId(parsed), adminSecretKey: r.admin.secretKey });
  await a.onRotate(encodeRotation(next));
  assert.equal(a.epoch, 1); assert.equal(a.permissions.ready, false); assert.ok(a.authorityConflict);
});

test('conflicting histories survive restart and a remaining member on either branch can accept creator repair', async t => {
  const { SharedVault } = require('../src/main/collab/shared');
  const r = await room(t), a = await r.member('creator'), d = await r.member('remaining');
  a.announce('Creator', 0); d.announce('Remaining', 1);
  let link = connect(a, d); await until(() => link.pa.policy.ready && link.pb.policy.ready && a.roster.list().length === 2);
  link.close();
  const keep = [a, d].map(s => s.device.publicKey.toString('hex'));
  const branch = removed => {
    const key = keys.newVaultKey(), raw = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [removed], keep, adminSecretKey: r.admin.secretKey });
    return { key, epoch: 1, parsed: readRotation(encodeRotation(raw), a.adminPublicKey, r.id) };
  };
  const left = branch('ab'.repeat(32)), right = branch('cd'.repeat(32));
  await a.applyRotation(left); await d.applyRotation(right);
  await a.onRotate(encodeRotation(right.parsed)); await a.close();
  const next = await new SharedVault({ id: a.id, root: a.root, dataDir: a.dataDir, key: left.key, epoch: 1, device: a.device,
    credential: a.credential, adminPublicKey: a.adminPublicKey, adminSecretKey: r.admin.secretKey, trash: a.trash, sweepMs: 700 }).open();
  r.members.push(next); next.on('problem', () => {});
  assert.equal(next.permissions.ready, false); assert.equal(next.authorityConflict.length, 2);
  const service = await creatorService(r, next);
  await require('../src/main/collab/removal').repairConflict(service, r.id);
  d.on('rotated', change => d.applyRotation(change).catch(e => d.emit('problem', e)));
  link = connect(next, d); await until(() => d.epoch === 2);
  assert.ok(next.key.equals(d.key)); assert.equal(d.rotation.record.removed.length, 2);
  await until(() => next.permissions.ready);
  link = connect(next, d); await until(() => link.pa.policy.ready && link.pb.policy.ready);
});

test('a vault with verified lineage cannot silently downgrade to integer-only rotations', async t => {
  const r = await room(t), a = await r.member('creator'), keep = [a.device.publicKey.toString('hex')];
  const key = keys.newVaultKey(), anchored = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [], keep,
    predecessor: keyIdentity(0, r.key), adminSecretKey: r.admin.secretKey });
  await a.applyRotation({ key, epoch: 1, parsed: readRotation(encodeRotation(anchored), a.adminPublicKey, r.id) });
  const downgrade = makeRotation({ vaultId: r.id, epoch: 2, key: keys.newVaultKey(), removed: [], keep, adminSecretKey: r.admin.secretKey });
  await a.onRotate(encodeRotation(downgrade));
  assert.equal(a.epoch, 1); assert.ok(a.authorityConflict); assert.equal(a.permissions.ready, false);
});

test('a replacement that cannot join is destroyed before another resync can start', async t => {
  const { service, active, hold } = await fakeNetwork(t);
  t.mock.method(VaultSwarm.prototype, 'join', () => { throw new Error('join failed'); });
  hold.release(); await assert.rejects(service.resync('vault'), /join failed/);
  assert.equal(active.size, 0);
  await service.close(); assert.equal(active.size, 0);
});

test('shutdown disposes every replica even when one network fails to stop', async t => {
  const { service, hold, calls } = await fakeNetwork(t); let secondClosed = false;
  service.open.set('second', { swarm: { async destroy() { throw new Error('network stop failed'); } },
    shared: { async close() { secondClosed = true; } } });
  hold.release(); await assert.rejects(service.close(), /could not finish closing/);
  assert.equal(calls.closed, 1); assert.equal(secondClosed, true); assert.equal(service.open.size, 0);
});

test('a sealed handoff survives interruption before secret persistence', async t => {
  const { SharedVault } = require('../src/main/collab/shared');
  const { finishPending } = require('../src/main/collab/rotationService');
  const r = await room(t), a = await r.member('creator'), d = await r.member('member');
  const link = connect(a, d); await until(() => link.pa.policy.ready && link.pb.policy.ready); link.close();
  const key = keys.newVaultKey(), rotation = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [],
    keep: [a.device.publicKey.toString('hex')], adminSecretKey: r.admin.secretKey });
  const parsed = readRotation(encodeRotation(rotation, keys.sealFor(key, d.device.publicKey)), d.adminPublicKey, r.id);
  await d.saveRotation(parsed); await d.close();
  const next = await new SharedVault({ id: d.id, root: d.root, dataDir: d.dataDir, key: r.key, epoch: 0, device: d.device,
    credential: d.credential, adminPublicKey: d.adminPublicKey, trash: d.trash, sweepMs: 700 }).open();
  r.members.push(next);
  let secret = { key: r.key, epoch: 0, cred: d.credential };
  const service = { open: new Map([[r.id, { shared: next, device: next.device, swarm: { join() {} } }]]), notices: new Map(), emit() {},
    secrets: { vault: async () => secret, setVault: async (_id, value) => { secret = value; } } };
  await finishPending(service, r.id);
  assert.equal(next.epoch, 1); assert.ok(next.key.equals(key)); assert.ok(secret.key.equals(key));
});
