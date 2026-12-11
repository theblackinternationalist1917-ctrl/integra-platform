'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, apply, declare, operationId, person, room, connect, until, fixture, mesh } = require('./workflowSupport');
const { keys, signed, hash, envelope } = require('../src/main/workflows/crypto');
const { transfer, accept } = require('../src/main/workflows/pairing');
const { newTicket } = require('../src/main/collab/admission');
const { WorkflowRuntime } = require('../src/main/workflows/runtime');

test('unassigned report completion is shared immediately; individual extensions never gate the plan', async t => {
  const { a, members: [, b, c], id } = await setup(t);
  const item = { ...a.workflows.head(id).record.plan.items[0], policy: 'any' };
  await apply(a.workflows, 'upsertItem', { workflow: id, item });
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: item.id }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => b.workflows.head(id).grants.length === 1);
  await declare(b, id); await until(async () => (await c.workflows.inspect(id)).progress.phases.phase.ready);
  await until(() => a.workflows.events.size === 1);
  await until(() => b.workflows.head(id).record.plan.revision === a.workflows.head(id).record.plan.revision);
  const extension = { ...item, id: 'my_extension', title: 'Extra reading', parent: item.id, contribution: 'individual', policy: 'individual' };
  const pending = await apply(b.workflows, 'upsertItem', { workflow: id, item: extension }); assert.equal(pending.pending, true);
  await until(() => c.workflows.head(id).record.plan.items.length === 2 && b.workflows.head(id).record.plan.items.length === 2);
  assert.equal((await c.workflows.inspect(id)).progress.phases.phase.ready, true);
  assert.deepEqual((await c.workflows.inspect(id)).private.extensions, {});
  assert.equal((await b.workflows.inspect(id)).private.extensions.my_extension, person(b));
  assert.equal((await a.workflows.inspect(id)).private.extensions.my_extension, person(b));
  await b.workflows.prepareCredentials(id);
  await until(() => b.workflows.head(id).grants.length === 2);
  await declare(b, id, 'complete', 'my_extension'); await until(() => c.workflows.events.size === 2);
  assert.equal((await c.workflows.inspect(id)).progress.phases.phase.ready, true);
  assert.equal((await c.workflows.inspect(id)).progress.individual.my_extension.state, 'complete');
  await until(() => a.workflows.events.size === 2);
  await c.workflows.prepareCredentials(id); await until(() => c.workflows.head(id).grants.length === 3);
  await declare(c, id, 'retract'); await until(async () => !(await b.workflows.inspect(id)).progress.phases.phase.ready);
  assert.equal((await c.workflows.inspect(id)).private.responsibilities.find(r => r.item === 'report').completion.state, 'incomplete');
});
test('four-person curriculum records future work early while collective readiness waits', async t => {
  const { a, members, id } = await setup(t, 3);
  // A distinct curriculum, because changing goal type is not a content edit.
  const plan = structuredClone(fixture.plan); plan.id = 'curriculum'; plan.vault = a.id; plan.type = 'curriculum'; plan.mode = 'fixed';
  plan.items = ['report', 'future'].map(i => ({ ...plan.items[0], id: i, policy: 'participants', dependencies: i === 'future' ? ['report'] : [] }));
  await apply(a.workflows, 'create', { plan });
  await apply(a.workflows, 'publishRequirements', { workflow: plan.id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: plan.items.map(i => ({ item: i.id })) } });
  await until(async () => (await members[3].workflows.inspect(plan.id))?.private.responsibilities.length === 2);
  await members[3].workflows.prepareCredentials(plan.id);
  await until(() => members[3].workflows.head(plan.id).grants.length === 2);
  await declare(members[3], plan.id); await declare(members[3], plan.id, 'complete', 'future');
  await until(() => a.workflows.events.size === 2);
  const view = await members[3].workflows.inspect(plan.id);
  assert.equal(view.private.responsibilities.find(v => v.item === 'future').completion.state, 'complete');
  assert.equal(view.progress.phases.phase.ready, false);
  await members[3].workflows.saveLearning(plan.id, { passed: true, grade: 100 });
  assert.equal(a.workflows.events.size, 2);
  await declare(members[3], plan.id, 'retract');
  assert.equal((await members[3].workflows.inspect(plan.id)).private.responsibilities.find(v => v.item === 'future').completion.state, 'complete');
});
test('one person on two devices counts once; explicit owner pairing enables causal conflict reconciliation', async t => {
  const r = await room(t), a = await r.member('admin'); a.announce('Admin', 0);
  const ticket = newTicket(r.id, r.admin.secretKey);
  async function ownDevice(name) {
    const device = keys.newSigningPair(), credential = r.credentialFor(device, { ticket });
    const s = await r.member(name, {}, { device, credential, creator: false }); s.announce(name, 1); return s;
  }
  const b = await ownDevice('owner'), c = await ownDevice('owner2');
  const net = mesh(), ab = net.link(a, b);
  await until(() => [a, b].every(s => s.permissions.ready && s.roster.list().length === 2) || net.heal());
  const ac = net.link(a, c);
  await until(() => [a, b, c].every(s => s.permissions.ready && s.roster.list().length === 3) || net.heal());
  await a.workflows.upgrade('paired_generation', [], { directCreator: true, consumers: ['goals-v1', 'curricula-v1', 'overview-v1'] });
  const plan = structuredClone(fixture.plan); plan.vault = a.id; plan.type = 'curriculum'; plan.mode = 'fixed'; plan.items[0].policy = 'participants';
  await apply(a.workflows, 'create', { plan });
  await apply(a.workflows, 'publishRequirements', { workflow: plan.id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: 'report' }] } });
  assert.equal(a.workflows.head(plan.id).record.plan.requirements[0].work[0].slots.length, 2);
  await until(async () => (await b.workflows.inspect(plan.id))?.private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(plan.id); await until(() => [b, c].every(s => s.workflows.head(plan.id).grants.length === 1));
  assert.equal((await c.workflows.inspect(plan.id)).private.responsibilities[0].provisioning, 'paired-device-required');
  await assert.rejects(() => declare(c, plan.id), /Pair/);
  const slot = (await b.workflows.inspect(plan.id)).private.responsibilities[0].id;
  await assert.rejects(() => transfer(b.workflows, { workflow: plan.id, slot, target: c.device.publicKey.toString('hex') }), /direct command/);
  const box = await transfer(b.workflows, { workflow: plan.id, slot, target: c.device.publicKey.toString('hex') }, { directUser: true });
  await accept(c.workflows, box, { directUser: true });
  ab.close(); ac.close(); await declare(b, plan.id); await declare(c, plan.id, 'retract');
  const bc = connect(b, c); t.after(() => bc.close());
  await until(() => b.workflows.events.size === 2 && c.workflows.events.size === 2);
  assert.equal((await b.workflows.inspect(plan.id)).private.responsibilities[0].completion.state, 'conflict');
  await declare(c, plan.id); await until(() => b.workflows.events.size === 3);
  assert.equal((await b.workflows.inspect(plan.id)).private.responsibilities[0].completion.state, 'complete');
  assert.equal((await b.workflows.inspect(plan.id)).progress.phases.phase.ready, false); // Creator still required.
});
test('reassignment and exemption retain verified history and reject revoked offline work for recovery', async t => {
  const { a, members: [, b, c], links, id } = await setup(t);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: 'report', people: [person(b)] }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => b.workflows.head(id).grants.length === 1);
  await declare(b, id); await until(() => a.workflows.events.size === 1); links[0].close();
  await declare(b, id, 'retract');
  const offline = Object.values(b.workflows.storage.data.records).filter(r => r.kind === 'receipt').at(-1);
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 1,
    requirement: { id: 'phase', work: [{ item: 'report', people: [person(c)], excused: [person(c)] }] } });
  const rejected = await a.workflows.receive(offline); assert.ok(rejected.rejected);
  assert.equal((await a.workflows.inspect(id)).progress.phases.phase.ready, true);
  assert.equal(a.workflows.events.size, 1);
  assert.equal(a.workflows.storage.data.rejected[hash(offline)].packet.event.value, 'retract');
  const raw = a.workflows.head(id).record;
  assert.equal(raw.grants.length, 0); // An exemption is not somebody's signature.
  assert.equal(raw.plan.requirements[0].revision, 2);
});
