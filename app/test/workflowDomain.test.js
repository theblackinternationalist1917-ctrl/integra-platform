'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('../contracts/workflow-v1.json');
const domain = Promise.all([import('../src/renderer/js/workflows/contracts.js'), import('../src/renderer/js/workflows/completion.js'), import('../src/renderer/js/workflows/projection.js')]).then(([a, b, c]) => ({ ...a, ...b, ...c }));
const event = (id, item, slot, value = 'complete', parents = []) => ({ v: 1, id, vault: 'fixture_vault', workflow: 'workflow_fixture', item,
  slot, value, parents, requirement: 'phase', revision: 1, grant: 'a'.repeat(64), signature: 'b'.repeat(128) });
test('four learners study ahead; only explicit work/participant requirements gate readiness', async () => {
  const d = await domain, p = structuredClone(fixture.plan); p.type = 'curriculum'; p.mode = 'fixed';
  p.items = ['first', 'future'].map((id, n) => ({ ...p.items[0], id, policy: 'participants', parent: n ? 'first' : null, dependencies: n ? ['first'] : [] }));
  p.items.push({ ...p.items[0], id: 'extension', contribution: 'individual', policy: 'individual' });
  p.requirements = [{ id: 'phase', revision: 1, work: p.items.slice(0, 2).map(i => ({ item: i.id,
    slots: ['one', 'two', 'three', 'four'].map(id => ({ id, state: 'required' })) })) }];
  d.workflow(p);
  const events = [event('early_first', 'first', 'four'), event('early_future', 'future', 'four')];
  let state = d.completionState(p, events);
  assert.equal(state.phases.phase.ready, false); assert.equal(state.work['phase:future'].slots.four.state, 'complete');
  events.push(...['one', 'two', 'three'].flatMap(slot => ['first', 'future'].map(i => event(`${slot}_${i}`, i, slot))));
  state = d.completionState(p, events); assert.equal(state.phases.phase.ready, true);
  p.requirements[0].work.push({ item: 'extension', slots: [] }); assert.throws(() => d.workflow(p), /Individual/);
});
test('causal conflicts converge without clocks and reopening preserves later personal declarations', async () => {
  const d = await domain;
  const a = event('a', 'report', 'one'), b = event('b', 'report', 'one', 'retract');
  assert.equal(d.declaration([a, b]).state, 'conflict');
  const resolved = event('c', 'report', 'one', 'complete', ['a', 'b']);
  assert.deepEqual(d.declaration([resolved, b, a]), { heads: ['c'], state: 'complete' });
  assert.throws(() => d.declaration([event('bad', 'report', 'one', 'complete', ['absent'])]), /Missing/);
  assert.throws(() => d.declaration([{ ...a, parents: ['a'] }]), /cycle/);
  const long = Array.from({ length: 10000 }, (_, n) => ({ id: `event_${n}`, value: 'complete', parents: n ? [`event_${n - 1}`] : [] }));
  assert.deepEqual(d.declaration(long.reverse()), { heads: ['event_9999'], state: 'complete' });
  const concurrent = Array.from({ length: 300 }, (_, n) => event(`head_${n}`, 'report', `slot_${n}`));
  const retraction = event('reopened', 'report', 'one', 'retract', concurrent.map(e => e.id)); d.completion(retraction);
  assert.equal(d.declaration([...concurrent, retraction]).state, 'incomplete');
});
test('unassigned group report, excused requirements and portable authority stripping', async () => {
  const d = await domain, p = structuredClone(fixture.plan);
  p.requirements = [{ id: 'phase', revision: 1, work: [{ item: 'report', slots: [] }] }];
  assert.equal(d.completionState(p, [event('done', 'report', 'one')]).phases.phase.ready, true);
  p.items[0].policy = 'assigned'; p.requirements[0].work[0].slots = [{ id: 'one', state: 'required' }, { id: 'two', state: 'excused' }];
  d.workflow(p); assert.equal(d.completionState(p, [event('done', 'report', 'one')]).phases.phase.ready, true);
  assert.deepEqual(d.portable(p).requirements, []);
  const imported = d.imported(p, { vault: 'another_vault', id: 'another_plan' });
  assert.equal(imported.vault, 'another_vault'); assert.equal(imported.items[0].policy, 'any'); assert.deepEqual(imported.requirements, []);
  p.overview = { kind: 'note', content: '', note: 'note_id' };
  assert.throws(() => d.portable(p), /Resolve/);
  assert.deepEqual(d.portable(p, { overviewContent: 'Portable purpose' }).overview, { kind: 'inline', content: 'Portable purpose', note: null });
  const invalid = structuredClone(p); invalid.items[0].doneBy = 'Alice'; assert.throws(() => d.workflow(invalid));
  const h = 'f'.repeat(64), projection = { capabilities: fixture.capabilities, plan: fixture.plan, heads: [h], revisions: { [h]: 0 },
    conflict: false, progress: { phases: {}, work: {}, individual: {} },
    private: { responsibilities: [], extensions: {}, nominations: [], coordination: [], learning: {} } };
  d.projection(projection, { person: 'viewer', admin: false });
  projection.private.responsibilities.push({ id: 'slot', person: 'someone_else', item: 'report', requirement: 'phase', revision: 1,
    state: 'required', provisioning: 'pending', completion: { heads: [], state: 'incomplete' } });
  assert.throws(() => d.projection(projection, { person: 'viewer', admin: false }), /Unauthorized ownership/);
});
