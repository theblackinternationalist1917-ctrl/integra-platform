'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { connect, until } = require('./collabRoom');
const { setup, apply, declare, operationId } = require('./workflowSupport');
const { personOf } = require('../src/main/collab/groups');
const { WorkflowRuntime } = require('../src/main/workflows/runtime');
const { EventEmitter } = require('node:events');
async function provision(s, id) { await s.workflows.prepareCredentials(id); }
test('expanded course content is sent only to peers that support it', async () => {
  const { sync, wire, receiveWorkflow } = require('../src/main/workflows/transport');
  const { hash } = require('../src/main/workflows/crypto');
  const peer = courseFormat => ({ courseFormat, workflowVersion: 1, policy: { ready: true }, indexSynced: true,
    messages: [], sendWorkflow(op, value) { this.messages.push({ op, value }); } });
  const [old, current] = [peer(3), peer(4)];
  const checkpoint = { kind: 'checkpoint' }, legacy = { kind: 'content', course: { version: 3 } };
  const expanded = { kind: 'content', course: { version: 4 } };
  const runtime = Object.assign(new EventEmitter(), { checkpoint, shared: { peers: [old, current], permissions: { hash: 'policy' } },
    storage: { data: { records: Object.fromEntries([legacy, expanded].map(entry => [hash(entry), entry])) } } });
  old.shared = current.shared = { ...runtime.shared, workflows: runtime };
  sync(runtime, old);
  sync(runtime, current);
  assert.deepEqual(old.messages.find(m => m.op === 'digest').value.ids, [hash(legacy)]);
  assert.ok(current.messages.find(m => m.op === 'digest').value.ids.includes(hash(expanded)));
  wire(runtime); runtime.emit('record', expanded);
  assert.equal(old.messages.some(m => m.value === expanded), false);
  assert.equal(current.messages.some(m => m.value === expanded), true);
  await receiveWorkflow(old, { version: 1, op: 'want', policy: 'policy' }, Buffer.from(JSON.stringify({ ids: [hash(expanded)] })));
  assert.equal(old.messages.some(m => m.value === expanded), false);
});

test('shared reading and glossary arrive offline and reading progress stays private', async t => {
  const { a, members: [, b] } = await setup(t, 1);
  const { CourseStore } = require('../src/main/goals/courses');
  const { SharedCurricula } = require('../src/main/curricula/shared');
  const path = require('node:path');
  const store = new CourseStore(path.join(a.dataDir, 'reference-author'));
  const raw = JSON.parse(await fs.readFile(path.join(__dirname, '../src/main/goals/sampleCourse.json'), 'utf8'));
  raw.units[0].items.unshift({ id: 'ratios-explained', kind: 'reading', title: 'Ratios explained',
    sections: [{ title: 'Definition', body: 'A ratio compares quantities.' }] });
  raw.units[0].glossary = [{ term: 'Ratio', definition: 'A comparison by division.' }];
  const { id } = await store.add(raw);
  const access = (member, courses) => new SharedCurricula({ workflows: { current: async () => member.workflows }, courses, dataDir: member.dataDir });
  const author = access(a, store), learner = access(b);
  const shared = await author.publish({ operationId: operationId(), course: id });
  await until(() => b.workflows.content(shared.id));
  const before = await learner.open(shared.id);
  assert.equal(before.course.units[0].items[0].kind, 'reading');
  assert.deepEqual(before.course.units[0].glossary, raw.units[0].glossary);
  assert.equal(JSON.stringify(before.course).includes('"answer"'), false);
  await learner.step(shared.id, 'ratios-explained', 0, true);
  const after = await learner.open(shared.id);
  assert.ok(after.progress.lessons['ratios-explained'].done);
  assert.notEqual(after.shared.items['ratios-explained'].mine?.state, 'complete');
  assert.equal((await author.open(shared.id)).progress.lessons['ratios-explained'], undefined);
});
test('assigned completions sync with all admins offline; private ownership and learning stay private', async t => {
  const { a, members: [, b, c], links, id } = await setup(t);
  const people = [b, c].map(s => personOf(s.roster.entry(s.device.publicKey.toString('hex'))));
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: 'report', people }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1 && (await c.workflows.inspect(id)).private.responsibilities.length === 1);
  await provision(b, id); await provision(c, id);
  await until(() => [a, b, c].every(s => s.workflows.head(id).grants.length === 2));
  links.forEach(l => l.close()); const link = connect(b, c); t.after(() => link.close());
  await until(() => [...b.peers].some(p => p.device === c.device.publicKey.toString('hex') && p.policy.ready));
  await b.workflows.saveLearning(id, { answers: ['private answer'], score: 98, feedback: 'private feedback' });
  await declare(b, id);
  await until(() => c.workflows.events.size === 1);
  assert.equal((await c.workflows.inspect(id)).progress.phases.phase.ready, false);
  await declare(c, id); await until(() => b.workflows.events.size === 2);
  assert.equal((await b.workflows.inspect(id)).progress.phases.phase.ready, true);
  assert.deepEqual((await c.workflows.inspect(id)).private.learning, {});
  const publicDisk = await fs.readFile(b.workflows.storage.dir + '/journal.json', 'utf8');
  for (const person of people) assert.equal(publicDisk.includes(person), false);
  for (const secret of ['private answer', 'private feedback']) assert.equal(publicDisk.includes(secret), false);
  const exported = JSON.stringify(await b.workflows.exported(id));
  assert.equal(exported.includes('private answer'), false); assert.equal(exported.includes('publicKey'), false);
  assert.equal((await c.workflows.inspect(id)).private.responsibilities.length, 1);
  const saved = b.workflows; await saved.close(); b.workflows = await new WorkflowRuntime(b).open();
  assert.equal((await b.workflows.inspect(id)).progress.phases.phase.ready, true);
  assert.equal((await b.workflows.inspect(id)).private.learning.score, 98);
});
test('forgery, replay, cross-vault and stale commands cannot alter completion', async t => {
  const { a, members: [, b], id } = await setup(t, 1), person = personOf(b.roster.entry(b.device.publicKey.toString('hex')));
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: 'report', people: [person] }] } });
  await until(async () => (await b.workflows.inspect(id)).private.responsibilities.length === 1);
  await provision(b, id); await until(() => b.workflows.head(id).grants.length === 1);
  await assert.rejects(() => b.workflows.declareCompletion({}), /direct user/);
  const view = await a.workflows.inspect(id);
  await assert.rejects(() => a.workflows.declareCompletion({ operationId: operationId(), workflow: id, expectedRevision: view.plan.revision,
    slot: view.private.responsibilities[0].id, expectedRequirementRevision: 1, value: 'complete' }, { directUser: true }), /responsible/);
  await declare(b, id); await until(() => a.workflows.events.size === 1);
  const receipt = Object.values(a.workflows.storage.data.records).find(r => r.kind === 'receipt');
  assert.equal((await a.workflows.receive(receipt)).duplicate, true);
  const forged = structuredClone(receipt); forged.event.value = 'retract';
  assert.ok((await a.workflows.receive(forged)).rejected);
  const cross = { ...receipt, vault: 'other_vault' }; assert.ok((await a.workflows.receive(cross)).rejected);
  await assert.rejects(() => a.workflows.apply({ operationId: operationId(), workflow: id, action: 'edit', expectedRevision: 0, patch: { title: 'stale' } }), /changed/);
  assert.equal(a.workflows.events.size, 1);
  assert.ok(Object.keys(a.workflows.storage.data.rejected).length >= 2);
});
module.exports = { setup, apply, declare, operationId };
