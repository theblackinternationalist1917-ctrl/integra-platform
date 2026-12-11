'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { duplexPair } = require('node:stream');
const { setup, apply, declare, person, until, operationId, room, fixture } = require('./workflowSupport');
const { WorkflowRuntime } = require('../src/main/workflows/runtime');
const { hash, envelope } = require('../src/main/workflows/crypto');
const { FrameReader, encode } = require('../src/main/collab/wire');
const { makeRotation, encodeRotation, readRotation } = require('../src/main/collab/members');
const keys = require('../src/main/collab/keys');
const groups = require('../src/main/collab/groups');

test('unassigned tasks complete without inventing a shared phase', async t => {
  const { a, id } = await setup(t, 0);
  await apply(a.workflows, 'upsertItem', { workflow: id, item: { ...a.workflows.head(id).record.plan.items[0], policy: 'any' } });
  await a.workflows.prepareCredentials(id); await declare(a, id);
  const view = await a.workflows.inspect(id);
  assert.deepEqual(view.progress.phases, {});
  assert.equal(view.progress.work['task_report:report'].complete, true);
});
test('out-of-order receipt dependencies survive a restart and converge after catch-up', async t => {
  const { a, members: [, b, c], links, id } = await setup(t);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: [{ item: 'report', people: [person(b)] }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => [a, b, c].every(s => s.workflows.head(id).grants.length === 1));
  links.forEach(l => l.close()); await declare(b, id); await declare(b, id, 'retract');
  const receipts = Object.values(b.workflows.storage.data.records).filter(r => r.kind === 'receipt');
  assert.equal((await c.workflows.receive(receipts[1])).pending, true);
  assert.equal(c.workflows.events.size, 0);
  await c.workflows.close(); c.workflows = await new WorkflowRuntime(c).open();
  assert.equal(c.workflows.pending.size, 1);
  await c.workflows.receive(receipts[0]); assert.equal(c.workflows.events.size, 2);
  assert.equal((await c.workflows.inspect(id)).progress.phases.phase.ready, false);
  assert.equal(c.workflows.pending.size, 0);
});
test('concurrent administrator revisions require explicit causal reconciliation', async t => {
  const { a, id } = await setup(t, 0), old = a.workflows.head(id), base = old.record;
  const left = envelope(a, 'manifest', { plan: { ...base.plan, revision: 1, title: 'Direction A' }, previous: old.heads,
    grants: base.grants, boxes: base.boxes, operationId: operationId() });
  const right = envelope(a, 'manifest', { plan: { ...base.plan, revision: 1, title: 'Direction B' }, previous: old.heads,
    grants: base.grants, boxes: base.boxes, operationId: operationId() });
  await a.workflows.receive(left); await a.workflows.receive(right);
  assert.equal((await a.workflows.inspect(id)).conflict, true);
  await assert.rejects(() => apply(a.workflows, 'edit', { workflow: id, patch: { title: 'Silent overwrite' } }), /changed/);
  const heads = a.workflows.head(id).heads;
  await a.workflows.apply({ operationId: operationId(), action: 'reconcile', workflow: id, expectedRevision: 1,
    expectedHeads: heads, chooseHead: hash(right) });
  assert.equal(a.workflows.head(id).conflict, false);
  assert.equal(a.workflows.head(id).record.plan.title, 'Direction B');
  assert.equal(a.workflows.manifests.size, 4);
});
test('membership departure revokes new signatures while preserving accepted completion history', async t => {
  const { r, a, members: [, b, c], id } = await setup(t);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: [{ item: 'report', people: [person(b)] }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => [a, b, c].every(s => s.workflows.head(id).grants.length === 1));
  await declare(b, id); await until(() => a.workflows.events.size === 1);
  const nextKey = keys.newVaultKey(), removed = [b.device.publicKey.toString('hex')];
  const rotation = makeRotation({ vaultId: r.id, epoch: 1, key: nextKey, removed, tickets: [person(b)],
    keep: [a.device.publicKey.toString('hex'), c.device.publicKey.toString('hex')], adminSecretKey: r.admin.secretKey });
  const parsed = readRotation(encodeRotation(rotation), a.adminPublicKey, r.id);
  await a.applyRotation({ key: nextKey, epoch: 1, parsed });
  await declare(b, id, 'retract');
  const offline = Object.values(b.workflows.storage.data.records).filter(r => r.kind === 'receipt').at(-1);
  assert.ok((await a.workflows.receive(offline)).rejected);
  assert.equal(a.workflows.events.size, 1);
  assert.equal((await a.workflows.inspect(id)).progress.phases.phase.ready, true);
});
test('incompatible clients are refused before receiving upgraded workflow data', async t => {
  const { r, a, id } = await setup(t, 0), b = await r.member('old_client'); b.announce('Old client', 1);
  const [x, y] = duplexPair(), handshakeHash = crypto.randomBytes(64), write = y.write.bind(y);
  y.write = (buffer, ...args) => {
    if (buffer[4] === 1) {
      const [frame] = new FrameReader().push(buffer); delete frame.header.workflows;
      return write(encode('AUTH', frame.header), ...args);
    }
    return write(buffer, ...args);
  };
  const pa = a.attach(x, { remoteKey: b.device.publicKey, handshakeHash });
  const pb = b.attach(y, { remoteKey: a.device.publicKey, handshakeHash });
  let reason; pa.on('close', value => { reason = value; });
  await until(() => pa.closed);
  assert.equal(pa.authed, false); assert.match(reason, /Update Integra/);
  assert.equal(b.workflows.head(id), null); pb.close();
});
test('a declaration is durable before any transmission and operation replay is idempotent', async t => {
  const { a, id } = await setup(t, 0);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: [{ item: 'report', people: ['creator'] }] } });
  await a.workflows.prepareCredentials(id);
  let published;
  a.workflows.on('record', record => { if (record.kind === 'receipt') published = fs.readFile(a.workflows.storage.dir + '/journal.json', 'utf8'); });
  const view = await a.workflows.inspect(id), slot = view.private.responsibilities[0];
  const command = { operationId: operationId(), workflow: id, expectedRevision: view.plan.revision,
    slot: slot.id, expectedRequirementRevision: slot.revision, value: 'complete' };
  const first = await a.workflows.declareCompletion(command, { directUser: true });
  assert.ok(JSON.parse(await published).records);
  assert.deepEqual(await a.workflows.declareCompletion(command, { directUser: true }), first);
  assert.equal(a.workflows.events.size, 1);
});

test('lost owner credentials require fresh authorization; an admin never receives or substitutes the owner key', async t => {
  const { a, members: [, b], id } = await setup(t, 1);
  const requirement = { id: 'phase', work: [{ item: 'report', people: [person(b)] }] };
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => [a, b].every(s => s.workflows.head(id).grants.length === 1));
  await declare(b, id); await until(() => a.workflows.events.size === 1);
  const oldGrant = b.workflows.head(id).grants[0];
  assert.equal(a.workflows.storage.local.keys[oldGrant.slot], undefined);
  delete b.workflows.storage.local.keys[oldGrant.slot]; await b.workflows.storage.saveLocal();
  await assert.rejects(() => declare(b, id, 'retract'), /recover/);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 1, requirement });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities[0]?.revision === 2);
  await b.workflows.prepareCredentials(id); await until(() => [a, b].every(s => s.workflows.head(id).grants.length === 1));
  const nextGrant = b.workflows.head(id).grants[0];
  assert.notEqual(nextGrant.publicKey, oldGrant.publicKey);
  assert.equal(a.workflows.storage.local.keys[nextGrant.slot], undefined);
  await declare(b, id); await until(() => a.workflows.events.size === 2);
  assert.equal((await a.workflows.inspect(id)).progress.phases.phase.ready, true);
});

test('a key rotation racing durable persistence quarantines the receipt before publication', async t => {
  const { r, a, id } = await setup(t, 0);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: [{ item: 'report', people: ['creator'] }] } });
  await a.workflows.prepareCredentials(id);
  const key = keys.newVaultKey(), rotation = makeRotation({ vaultId: r.id, epoch: 1, key, removed: [],
    keep: [a.device.publicKey.toString('hex')], adminSecretKey: r.admin.secretKey });
  const parsed = readRotation(encodeRotation(rotation), a.adminPublicKey, r.id);
  const save = a.workflows.storage.save.bind(a.workflows.storage); let rotate = true, broadcasts = 0;
  a.workflows.storage.save = async guard => {
    if (rotate) { rotate = false; await a.applyRotation({ key, epoch: 1, parsed }); }
    return save(guard);
  };
  a.workflows.on('record', record => { if (record.kind === 'receipt') broadcasts++; });
  await assert.rejects(() => declare(a, id), /authority changed/);
  assert.equal(a.workflows.events.size, 0); assert.equal(broadcasts, 0);
  assert.ok(Object.values(a.workflows.storage.data.rejected).some(r => r.packet.kind === 'receipt'));
});

test('group-scoped receipts wait durably for signed group metadata and complete after ordinary index catch-up', async t => {
  const { a, members: [, b, c], links } = await setup(t);
  links[1].close();
  const group = groups.saveGroup(a.docs.index, { name: 'Research group', people: [person(b)], device: a.device,
    members: a.roster.list(), isAdmin: d => a.permissions.isAdmin(d) });
  const plan = structuredClone(fixture.plan); plan.id = 'group_plan'; plan.vault = a.id; plan.group = group;
  await apply(a.workflows, 'create', { plan });
  await until(() => groups.readGroups(b.docs.index).some(g => g.id === group) && b.workflows.head(plan.id));
  await b.workflows.prepareCredentials(plan.id); await until(() => [a, b].every(s => s.workflows.head(plan.id).grants.length === 1));
  await declare(b, plan.id); await until(() => a.workflows.events.size === 1);
  for (const r of Object.values(a.workflows.storage.data.records).filter(r => (r.kind === 'manifest' && r.plan.id === plan.id)
    || (r.kind === 'grant' && r.workflow === plan.id))) await c.workflows.receive(r);
  const receipt = Object.values(a.workflows.storage.data.records).find(r => r.kind === 'receipt');
  assert.equal((await c.workflows.receive(receipt)).pending, true); assert.equal(c.workflows.events.size, 0);
  const link = require('./collabRoom').connect(a, c); t.after(() => link.close());
  await until(() => c.workflows.events.size === 1);
  assert.equal((await c.workflows.inspect(plan.id)).progress.work['task_report:report'].complete, true);
  assert.deepEqual((await c.workflows.inspect(plan.id)).private.responsibilities, []);
});

test('multiple admins provision once and another admin can explicitly take over pending authorization', async t => {
  const { a, members: [, b, c], links, id } = await setup(t);
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => [a, b, c].every(s => s.permissions.ready && s.permissions.hash === a.permissions.hash));
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: [{ item: 'report', people: [person(c)] }] } });
  await until(async () => (await c.workflows.inspect(id)).private.responsibilities.length === 1);
  // The other administrator must hold the creator's records before the links drop (slower machines lag).
  const held = s => Object.keys(s.workflows.storage.data.records).length;
  await until(() => held(b) === held(a) && held(c) === held(a));
  links.forEach(l => l.close()); const bc = require('./collabRoom').connect(b, c); t.after(() => bc.close());
  await until(() => bc.pa.policy.ready && bc.pb.policy.ready);
  await c.workflows.prepareCredentials(id);
  await until(() => Object.values(b.workflows.storage.data.records).some(r => r.kind === 'request'));
  assert.equal(b.workflows.head(id).grants.length, 0);
  await apply(b.workflows, 'refreshPolicy', { workflow: id });
  await until(() => [b, c].every(s => s.workflows.head(id).grants.length === 1));
  assert.equal(b.workflows.head(id).conflict, false); assert.equal(c.workflows.head(id).conflict, false);
  await declare(c, id); await until(() => b.workflows.events.size === 1);
  assert.equal((await b.workflows.inspect(id)).progress.phases.phase.ready, true);
});

test('provisioning many responsibilities appends compact grants without copying workflow content', async t => {
  const { a } = await setup(t, 0), w = a.workflows, plan = structuredClone(fixture.plan);
  plan.id = 'provision_scale'; plan.vault = a.id;
  plan.items = Array.from({ length: 80 }, (_, n) => ({ ...plan.items[0], id: `task_${n}`, policy: 'assigned' }));
  await apply(w, 'create', { plan });
  await apply(w, 'publishRequirements', { workflow: plan.id, expectedRequirementRevision: 0,
    requirement: { id: 'phase', work: plan.items.map(i => ({ item: i.id, people: ['creator'] })) } });
  const revision = w.head(plan.id).record.plan.revision;
  await w.prepareCredentials(plan.id);
  const records = Object.values(w.storage.data.records);
  assert.equal(w.head(plan.id).grants.length, 80); assert.equal(w.head(plan.id).record.plan.revision, revision);
  assert.equal(records.filter(r => r.kind === 'manifest' && r.plan.id === plan.id).length, 2);
  assert.equal(records.filter(r => r.kind === 'grant' && r.workflow === plan.id).length, 80);
  assert.ok((await fs.stat(w.storage.dir + '/journal.json')).size < 1024 * 1024);
});
