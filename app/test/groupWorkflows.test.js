'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Y = require('yjs');
const groups = require('../src/main/collab/groups');
const { setup, apply, declare, until, person, operationId, room } = require('./workflowSupport');
const { BoardService } = require('../src/main/boards/service');
const { coordinate, activate } = require('../src/main/boards/coordination');
const support = require('../src/main/workflows/support');
const options = s => ({ device: s.device, members: s.roster.list(), isAdmin: d => s.permissions.isAdmin(d) });
const home = parent => ({ version: 1, parent, archived: false, overview: '# Purpose\n\nA shared direction.', revision: -1 });
const board = s => new BoardService({ goals: { list: async () => [] }, vault: { isOpen: true, root: s.root, generation: 1 }, workflows: { current: async () => s.workflows } });
const command = (boards, doc, action, extra = {}) => coordinate(boards, { operationId: operationId(), source: doc.source, expectedRevision: doc.revision, action, ...extra }, { directUser: true });

test('subgroups enforce one level and subset membership, cascade removals atomically, and archive without deleting history', async t => {
  const { a, members: [, b, c] } = await setup(t);
  const doc = a.docs.index, save = value => groups.saveGroup(doc, { ...options(a), ...value });
  const parent = save({ name: 'Research', people: [person(b), person(c)], home: home(null) });
  const child = save({ name: 'Sources', people: [person(c)], home: home(parent) });
  const before = Y.encodeStateAsUpdate(doc);
  assert.throws(() => save({ name: 'Too deep', people: [person(c)], home: home(child) }), /top-level/);
  assert.throws(() => save({ name: 'Outside', people: ['creator'], home: home(parent) }), /parent group/);
  assert.deepEqual(Y.encodeStateAsUpdate(doc), before, 'invalid writes do not partially change the live index');
  let p = groups.readGroups(doc).find(g => g.id === parent);
  save({ id: parent, name: p.name, people: [person(b)], home: p.home, expectedRevision: 0 });
  const removed = groups.readGroups(doc).find(g => g.id === child);
  assert.deepEqual(removed.people, []); assert.equal(removed.epoch, 1);
  assert.equal(groups.openKey(doc, removed, 1, c.device), null);
  assert.throws(() => save({ id: parent, name: p.name, people: p.people, home: p.home, expectedRevision: 0 }), /Group changed/);
  p = groups.readGroups(doc).find(g => g.id === parent);
  save({ id: parent, name: p.name, people: p.people, home: { ...p.home, archived: true }, expectedRevision: 1 });
  assert.ok(groups.readGroups(doc).every(g => g.home.archived));
  const checkpoint = new Y.Doc(); groups.copyGroups(doc, checkpoint);
  assert.deepEqual(groups.readGroups(checkpoint), groups.readGroups(doc)); checkpoint.destroy();
  assert.throws(() => groups.deleteGroup(doc, parent), /Archive/);
  await until(() => groups.readGroups(b.docs.index).every(g => g.home.archived));
});

test('responsibility controls use frozen people, private projections, exemptions, promotion and revision conflicts', async t => {
  const { a, members: [, b, c], id } = await setup(t), boards = board(a);
  let doc = await boards.inspect({ workflow: id });
  doc = await command(boards, doc, 'configureResponsibility', { expectedRequirementRevision: 0,
    requirement: { item: 'report', policy: 'assigned', people: [person(b), person(c)], excused: [person(c)] } });
  assert.equal(doc.requirements[0].scope, 'task'); assert.equal(doc.responsibilities.length, 2);
  await until(async () => (await board(b).inspect({ workflow: id })).own.length === 1 && (await board(c).inspect({ workflow: id })).own.length === 1);
  const viewer = await board(b).inspect(doc.source);
  assert.equal(viewer.responsibilities.length, 1); assert.equal(viewer.responsibilities[0].person, person(b));
  assert.equal(viewer.requests.length, 0); assert.equal((await board(c).inspect(doc.source)).own[0].state, 'excused');
  await assert.rejects(() => command(board(b), viewer, 'configureResponsibility', { expectedRequirementRevision: 1,
    requirement: { item: 'report', policy: 'assigned', people: [person(c)], excused: [] } }), /Only administrators/);
  await b.workflows.prepareCredentials(id); await until(() => b.workflows.head(id).grants.length === 1);
  await declare(b, id); await until(async () => (await boards.inspect(doc.source)).nodes[0].status === 'done');
  doc = await boards.inspect(doc.source); const revision = doc.revision;
  doc = await command(boards, doc, 'configureResponsibility', { expectedRequirementRevision: 1,
    requirement: { item: 'report', policy: 'assigned', people: [person(b), person(c)], excused: [] } });
  assert.equal(doc.nodes[0].status, 'open'); assert.equal(a.workflows.events.size, 1);
  await assert.rejects(() => command(boards, { ...doc, revision }, 'nominate', { item: 'report' }), /changed/);
  const extension = { ...doc.nodes[0], id: 'personal', parent: 'report', contribution: 'individual', policy: 'individual' }; delete extension.status;
  await until(() => b.workflows.head(id).record.plan.revision === doc.revision);
  await apply(b.workflows, 'upsertItem', { workflow: id, item: extension });
  await until(() => a.workflows.head(id).record.plan.items.length === 2 && b.workflows.head(id).record.plan.items.length === 2);
  doc = await boards.inspect(doc.source);
  assert.equal(doc.nodes[1].contribution, 'individual'); assert.equal(doc.progress.work['task_personal:personal'], undefined);
  doc = await command(boards, doc, 'configureResponsibility', { expectedRequirementRevision: 0,
    requirement: { item: 'personal', policy: 'assigned', people: [person(b)], excused: [] } });
  assert.equal(doc.nodes[1].contribution, 'group'); assert.equal(doc.nodes[1].responsibility, undefined);
});

test('private help and nominations travel without leaking through peer views, public disk or portable content', async t => {
  const { a, members: [, b, c], id } = await setup(t), boards = board(b);
  let doc = await boards.inspect({ workflow: id });
  await command(boards, doc, 'nominate', { item: 'report' });
  await until(async () => (await board(a).inspect(doc.source)).nominations.length === 1 && (await board(b).inspect(doc.source)).nominations.length === 1);
  assert.deepEqual((await board(c).inspect(doc.source)).nominations, []);
  doc = await boards.inspect(doc.source);
  await command(boards, doc, 'support', { item: 'report', reason: 'help', message: 'Private clarification about our sources.' });
  await until(() => support.entries(a.workflows, id).length === 1);
  const request = support.entries(a.workflows, id)[0]; assert.equal(request.person, person(b));
  assert.equal(support.entries(c.workflows, id).length, 0);
  const disk = await fs.readFile(b.workflows.storage.dir + '/journal.json', 'utf8');
  assert.equal(disk.includes('Private clarification'), false); assert.equal(disk.includes(person(b)), false);
  assert.equal(JSON.stringify(await b.workflows.exported(id)).includes('clarification'), false);
  await assert.rejects(() => coordinate(boards, { operationId: operationId(), source: doc.source, expectedRevision: doc.revision, action: 'support', item: 'report', message: 'x', reason: 'help' }), /direct user/);
  await command(board(a), await board(a).inspect(doc.source), 'support', { item: 'report', reason: 'help', message: '', resolve: request.id });
  await until(() => support.entries(b.workflows, id)[0]?.resolved);
  assert.equal(support.entries(c.workflows, id).length, 0);
});

test('member board batches are processed through the same authority layer and never grant administrative edits', async t => {
  const { a, members: [, b], id } = await setup(t, 1), boards = board(b);
  let doc = await boards.inspect({ workflow: id });
  await boards.apply({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, changes: [{ action: 'addCard', title: 'My reading', individual: true }] });
  await until(() => a.workflows.head(id).record.plan.items.length === 2 && b.workflows.head(id).record.plan.items.length === 2);
  doc = await boards.inspect(doc.source); assert.equal(doc.nodes[1].contribution, 'individual');
  await assert.rejects(() => boards.apply({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, changes: [{ action: 'title', value: 'Hijacked' }] }), /administrators/);
});

test('creator enablement activates new boards without migrating legacy content, and refuses model/member enablement', async t => {
  const r = await room(t), a = await r.member('admin'); a.announce('Admin', 0);
  await a.runtime.work(async () => {});
  const b = await r.member('member'); b.announce('Member', 1);
  assert.equal(a.workflows.checkpoint, null);
  await assert.rejects(() => activate(board(a)), /Creator-controlled/);
  await assert.rejects(() => activate(board(b), { directUser: true }), /vault creator/);
  assert.deepEqual(await activate(board(a), { directUser: true }), { enabled: true });
  assert.equal(a.workflows.checkpoint.generation, 'shared_boards_v1');
  assert.deepEqual(a.workflows.checkpoint.sources, []);
  const id = groups.saveGroup(a.docs.index, { name: 'Writers', people: [person(b)], home: home(null), ...options(a) });
  const doc = await board(a).create({ native: true, shared: true, group: id, title: 'Report' });
  assert.equal(doc.group, id); assert.equal(doc.shared, true);
  assert.deepEqual(a.workflows.checkpoint.sources, []);
});

test('collective counts exclude individual work, and future completion remains independent of phase readiness', async t => {
  const { collectiveSummary } = await import('../src/renderer/js/workflows/progress.js');
  assert.deepEqual(collectiveSummary([{ id: 'a', parent: null, status: 'done', contribution: 'group' }, { id: 'b', parent: 'a', status: 'open', contribution: 'individual' }]), { total: 1, done: 1 });
  const { a, members: [, b], id } = await setup(t, 1);
  const item = { ...a.workflows.head(id).record.plan.items[0], id: 'future' };
  await apply(a.workflows, 'upsertItem', { workflow: id, item });
  await apply(a.workflows, 'publishRequirements', { workflow: id, expectedRequirementRevision: 0, requirement: { id: 'phase', work: [{ item: 'report', people: ['creator', person(b)] }, { item: 'future', people: ['creator', person(b)] }] } });
  await until(() => b.workflows.head(id).record.plan.requirements.length === 1);
  await b.workflows.prepareCredentials(id); await until(() => b.workflows.head(id).grants.length === 2);
  await declare(b, id, 'complete', 'future'); await until(() => a.workflows.events.size === 1);
  const view = await b.workflows.inspect(id); assert.equal(view.progress.phases.phase.ready, false);
  assert.equal(view.private.responsibilities.find(r => r.item === 'future').completion.state, 'complete');
});


test('retiring work from a phase restores standalone obligations, and archiving rejects new mutations without erasing receipts', async t => {
  const { a, members: [, b], id } = await setup(t, 1);
  const groupsDoc = a.docs.index, gid = groups.saveGroup(groupsDoc, { name: 'Team', people: ['creator', person(b)], home: home(null), ...options(a) });
  const boards = board(a); let doc = await boards.create({ native: true, group: gid, title: 'Team plan' });
  doc = await boards.apply({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, changes: [{ action: 'addCard', title: 'Outcome one' }, { action: 'addCard', title: 'Outcome two' }] });
  const [one, two] = doc.nodes;
  doc = await command(boards, doc, 'configureResponsibility', { expectedRequirementRevision: 1,
    requirement: { item: one.id, policy: 'assigned', people: ['creator'], excused: [] } });
  doc = await command(boards, doc, 'publishRequirements', { expectedRequirementRevision: 0, requirement: { id: 'shared_phase', scope: 'phase', work: [{ item: one.id, people: ['creator'] }, { item: two.id }] } });
  doc = await command(boards, doc, 'publishRequirements', { expectedRequirementRevision: 1, requirement: { id: 'shared_phase', scope: 'phase', work: [{ item: two.id }] } });
  const restored = doc.requirements.find(r => r.scope === 'task'); assert.equal(restored.work[0].item, one.id);
  assert.equal(doc.responsibilities.filter(r => r.item === one.id).length, 1);
  await a.workflows.prepareCredentials(doc.source.workflow);
  const view = await a.workflows.inspect(doc.source.workflow), slot = view.private.responsibilities.find(r => r.item === one.id);
  await a.workflows.declareCompletion({ operationId: operationId(), workflow: view.plan.id, expectedRevision: view.plan.revision, expectedRequirementRevision: slot.revision, slot: slot.id, value: 'complete' }, { directUser: true });
  const count = a.workflows.events.size, group = groups.readGroups(groupsDoc).find(g => g.id === gid);
  groups.saveGroup(groupsDoc, { id: gid, name: group.name, people: group.people, home: { ...group.home, archived: true }, expectedRevision: group.home.revision, ...options(a) });
  doc = await boards.inspect(doc.source); assert.equal(doc.archivedGroup, true); assert.equal(doc.nodes[0].status, 'done');
  await assert.rejects(() => boards.apply({ operationId: operationId(), source: doc.source, expectedRevision: doc.revision, changes: [{ action: 'addCard', title: 'No new work' }] }), /archived/);
  assert.equal(a.workflows.events.size, count);
  assert.ok((await a.workflows.exported(view.plan.id)).items.some(i => i.title === 'Outcome one'));
});


test('clients without group-home support are refused before receiving group metadata or workflow content', async t => {
  const { duplexPair } = require('node:stream'), crypto = require('node:crypto');
  const { encode, FrameReader } = require('../src/main/collab/wire');
  const { r, a, id } = await setup(t, 0);
  groups.saveGroup(a.docs.index, { name: 'Current group', people: ['creator'], home: home(null), ...options(a) });
  const b = await r.member('older_groups_client'); b.announce('Older client', 1);
  const [x, y] = duplexPair(), handshakeHash = crypto.randomBytes(64), write = y.write.bind(y);
  y.write = (buffer, ...args) => {
    if (buffer[4] === 1) { const [frame] = new FrameReader().push(buffer); delete frame.header.groupHomes; return write(encode('AUTH', frame.header), ...args); }
    return write(buffer, ...args);
  };
  const pa = a.attach(x, { remoteKey: b.device.publicKey, handshakeHash });
  const pb = b.attach(y, { remoteKey: a.device.publicKey, handshakeHash });
  let reason; pa.on('close', value => { reason = value; }); await until(() => pa.closed);
  assert.equal(pa.authed, false); assert.match(reason, /Update Integra to use group homes/);
  assert.equal(b.workflows.head(id), null); assert.equal(groups.readGroups(b.docs.index).length, 0); pb.close();
});
