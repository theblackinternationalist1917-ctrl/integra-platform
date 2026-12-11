'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { BoardService } = require('../src/main/boards/service');
const { GoalStore } = require('../src/main/goals/store');
const { OverviewNotes } = require('../src/main/boards/notes');
const { Vault } = require('../src/main/vault');
const { setup, operationId } = require('./workflowSupport');
const Y = require('yjs');
async function local(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-board-')); t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const root = path.join(dataDir, 'vault'); await fs.mkdir(root); const vault = new Vault(); await vault.open(root); t.after(() => vault.close());
  const goals = new GoalStore(dataDir), workflows = { current: async () => ({ shared: { local: true }, list: async () => [] }) };
  const boards = new BoardService({ goals, vault, workflows });
  let pinned = [];
  const pins = { general: async () => ({ pins: pinned.map(path => ({ path })), canPin: true }), setGeneral: async p => { pinned.push(p); } };
  const notes = new OverviewNotes({ dataDir, vault, workflows, pins, boards });
  return { goals, boards, notes, vault, dataDir, pins };
}
const mutate = (b, d, changes, directUser = false) => b.apply({ operationId: operationId(), source: d.source, expectedRevision: d.revision, changes }, { directUser });
test('manual and model commands share validation, preserve unrelated placement and refuse stale edits and containment cycles', async t => {
  const { boards, goals } = await local(t); let d = await boards.create();
  d = await mutate(boards, d, [{ action: 'addCard', title: 'Research', kind: 'frame' }]); const frame = d.nodes[0].id;
  d = await mutate(boards, d, [{ action: 'addCard', title: 'Read evidence', parent: frame }, { action: 'addCard', title: 'Write report', parent: frame }]);
  const [a, b] = d.nodes.filter(n => n.parent === frame), revision = d.revision;
  d = await mutate(boards, d, [{ action: 'arrange', board: { positions: { [frame]: { x: 80, y: 100 }, [a.id]: { x: 24, y: 24 } }, links: [{ from: a.id, to: b.id }] } }]);
  await assert.rejects(() => boards.apply({ operationId: operationId(), source: d.source, expectedRevision: revision, changes: [{ action: 'title', value: 'stale' }] }), /changed/);
  await assert.rejects(() => mutate(boards, d, [{ action: 'editCard', id: frame, patch: { parent: a.id } }]), /containment/);
  assert.equal((await boards.inspect(d.source)).nodes.length, 3);
  d = await mutate(boards, d, [{ action: 'editCard', id: a.id, patch: { title: 'Read the sources' } }]);
  assert.deepEqual(d.board.positions[frame], { x: 80, y: 100 }); assert.equal(d.nodes[2].id, b.id);
  await assert.rejects(() => mutate(boards, d, [{ action: 'complete', id: a.id, value: true }]), /direct user/);
  d = await mutate(boards, d, [{ action: 'complete', id: a.id, value: true }], true); assert.equal(d.nodes.find(n => n.id === a.id).status, 'done');
  const restarted = new BoardService({ goals: new GoalStore(path.dirname(goals.dir)), workflows: boards.workflows, vault: boards.vault });
  assert.deepEqual((await restarted.inspect(d.source)).board, d.board);
});
test('shared board geometry and Overview travel through the existing agenda; folding remains personal', async () => {
  const { writePlan, readPlans } = require('../src/main/collab/agenda');
  const { join, personal } = require('../src/main/goals/sharedPlans'), doc = new Y.Doc();
  const p = { id: 'plan001', title: 'Group', children: [{ id: 'frame001', kind: 'frame', title: 'Research', status: 'open', children: [
    { id: 'task001', title: 'Read', kind: 'task', status: 'open', children: [], collapsed: true },
  ] }], board: { positions: { task001: { x: 24, y: 32 } }, links: [] }, overview: { kind: 'inline', content: '# Purpose\n\nA shared report.', note: null }, shared: { root: '/vault' } };
  writePlan(doc, p); const read = readPlans(doc)[0]; assert.deepEqual(read.board, p.board); assert.deepEqual(read.overview, p.overview);
  const joined = join(read, personal(p), { id: 'vault', root: '/vault', name: 'Vault' }); assert.deepEqual(joined.board, p.board);
  assert.equal(joined.children[0].children[0].collapsed, true);
});
test('Overview preserves Markdown, follows renames, shows unavailable saved copies, and never silently unlinks', async t => {
  const { boards, notes, vault, pins } = await local(t); let d = await boards.create();
  const content = '# Shared purpose\n\n- [ ] Collect sources\n\n**Keep this format.**';
  d = await mutate(boards, d, [{ action: 'overview', value: { kind: 'inline', content, note: null } }]);
  assert.equal((await notes.read(d.source)).content, content);
  const result = await notes.change({ source: d.source, expectedRevision: d.revision, operationId: operationId(), action: 'create', path: 'Purpose.md' }); d = result.board;
  assert.equal((await pins.general()).pins[0].path, 'Purpose.md'); assert.equal((await notes.read(d.source)).content, content);
  await vault.rename('Purpose.md', 'Direction.md'); await notes.moved('Purpose.md', 'Direction.md');
  assert.equal((await notes.read(d.source)).path, 'Direction.md');
  await vault.read('Direction.md'); await vault.write('Direction.md', '# Changed purpose'); assert.equal((await notes.read(d.source)).content, '# Changed purpose');
  await fs.rename(vault.resolve('Direction.md'), vault.resolve('Moved externally.md'));
  assert.equal((await notes.read(d.source)).path, 'Moved externally.md');
  await vault.rename('Moved externally.md', 'Direction.md'); await notes.moved('Moved externally.md', 'Direction.md');
  await fs.unlink(vault.resolve('Direction.md')); await notes.removed('Direction.md');
  const missing = await notes.read(d.source); assert.equal(missing.available, false); assert.equal(missing.savedCopy, '# Changed purpose');
  await assert.rejects(() => notes.change({ source: d.source, expectedRevision: d.revision, operationId: operationId(), action: 'unlink' }), /explicitly/);
  const restored = await notes.change({ source: d.source, expectedRevision: d.revision, operationId: operationId(), action: 'unlink', useSavedCopy: true });
  assert.equal(restored.board.overview.content, '# Changed purpose');
});
test('native workflow frames never gate completion; board writes preserve permissions and private ownership', async t => {
  const { a, members: [, member], id } = await setup(t, 1);
  const make = s => new BoardService({ goals: { list: async () => [] }, vault: { isOpen: true, root: s.root, generation: 1 }, workflows: { current: async () => s.workflows } });
  const admin = make(a), other = make(member); let d = await admin.inspect({ workflow: id });
  d = await mutate(admin, d, [{ action: 'addCard', title: 'Organize', kind: 'frame' }]);
  const f = d.nodes.find(n => n.kind === 'frame'); assert.ok(f); assert.equal(a.workflows.head(id).record.plan.requirements.length, 0);
  const { until } = require('./workflowSupport'); await until(() => member.workflows.head(id)?.record.plan.revision === d.revision);
  const projected = await other.inspect({ workflow: id }); assert.equal(projected.admin, false); assert.deepEqual(projected.own, []);
  await assert.rejects(() => mutate(other, projected, [{ action: 'editCard', id: f.id, patch: { title: 'take direction' } }]), /own individual/);
  assert.ok(!JSON.stringify(projected).includes('doneBy'));
  const plan = structuredClone(a.workflows.head(id).record.plan); plan.id = 'curriculum1'; plan.type = 'curriculum'; plan.mode = 'fixed';
  plan.items = plan.items.filter(i => i.kind !== 'frame').map(i => ({ ...i, policy: 'participants' })); plan.revision = 0;
  await a.workflows.apply({ operationId: operationId(), action: 'create', expectedRevision: null, plan });
  let course = await admin.inspect({ workflow: plan.id });
  course = await mutate(admin, course, [{ action: 'overview', value: { kind: 'inline', content: '# Common document', note: null } }]);
  assert.equal(course.type, 'curriculum'); assert.equal(course.overview.content, '# Common document');
  await assert.rejects(() => mutate(admin, course, [{ action: 'addCard', title: 'Wrong surface' }]), /curriculum controls/);
});
test('board layout avoids automatic overlap, frames move contents by relative geometry and undo preserves stable identities', async () => {
  const { layoutBoard, validateContainment } = await import('../src/renderer/js/workflows/board.js');
  const { snapshot, difference } = await import('../src/renderer/js/planBoardModel.js');
  const nodes = [{ id: 'frame1', parent: null, kind: 'frame' }, { id: 'card01', parent: 'frame1', kind: 'goal' }, { id: 'card02', parent: null, kind: 'goal' }];
  const board = { positions: {}, links: [] }, layout = layoutBoard(nodes, board);
  const frame = layout.boxes.get('frame1'), card = layout.boxes.get('card02'); assert.ok(card.x >= frame.x + frame.width || card.y >= frame.y + frame.height);
  const first = layoutBoard(nodes, { positions: { frame1: { x: 120, y: 80 } }, links: [] }); assert.deepEqual(first.boxes.get('card01'), layout.boxes.get('card01'));
  assert.throws(() => validateContainment([{ id: 'frame1', parent: 'card01' }, { id: 'card01', parent: 'frame1' }]), /containment/);
  const before = snapshot({ title: 'Board', nodes: [], overview: { kind: 'inline', content: '', note: null }, board });
  const after = { ...before, nodes: nodes.map(n => ({ ...n, title: n.id })) };
  assert.deepEqual(difference(before, after).filter(c => c.action === 'put').map(c => c.node.id), ['frame1', 'card02', 'card01']);
  const { asGoalPlan } = await import('../src/renderer/js/planBoardModel.js'), { planProgress } = await import('../src/renderer/js/goalsModel.js');
  const view = asGoalPlan({ key: 'plan1', title: 'Board', source: { workflow: 'plan1' }, own: [], nodes: [
    { id: 'parent', parent: null, kind: 'goal', status: 'done', contribution: 'group' },
    { id: 'child1', parent: 'parent', kind: 'goal', status: 'open', contribution: 'group' },
    { id: 'extra1', parent: null, kind: 'goal', status: 'done', contribution: 'individual' },
  ] });
  assert.equal(planProgress(view), .5, 'a completed parent cannot make incomplete children or individual extensions count as collective completion');
});
test('portable boards retain frames, placement and inline Overview without inheriting note identities', async t => {
  const { goals } = await local(t), share = require('../src/main/goals/share');
  const p = await goals.save({ title: 'Portable', children: [{ id: 'frame001', kind: 'frame', title: 'Work', children: [{ id: 'task001', title: 'Read' }] }],
    board: { positions: { task001: { x: 24, y: 32 } }, links: [] }, overview: { kind: 'inline', content: '# Purpose', note: null } });
  const packed = await share.pack(await goals.raw(p.id), []), decoded = share.unpack(share.encode(packed.pkg));
  const card = decoded.input.children[0].children[0]; assert.notEqual(card.id, 'task001');
  assert.deepEqual(decoded.input.board.positions[card.id], { x: 24, y: 32 }); assert.equal(decoded.input.children[0].kind, 'frame');
  assert.deepEqual(decoded.input.overview, p.overview);
  const migrated = require('../src/main/workflows/legacy').convert([{ kind: 'plan', content: await goals.raw(p.id) }], 'vault');
  assert.deepEqual(migrated.targets[0].overview, p.overview); assert.deepEqual(migrated.targets[0].board, p.board);
  assert.equal(migrated.targets[0].items[0].kind, 'frame');
});
test('real board IPC and model entry points share authorization, while source selection and completion stay direct', async t => {
  const fixture = await local(t), handlers = new Map(), hostCalls = {};
  const { registerBoards } = require('../src/main/boards/register');
  registerBoards({ ...fixture, workflows: { current: fixture.boards.workflows.current }, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, hostCalls, getWindow: () => null });
  let d = await handlers.get('boards:create')({}, { title: 'Host board' });
  d = await hostCalls['boards.apply']({ operationId: operationId(), source: d.source, expectedRevision: d.revision, changes: [{ action: 'addCard', title: 'Read' }] });
  await assert.rejects(() => hostCalls['boards.apply']({ operationId: operationId(), source: d.source, expectedRevision: d.revision, changes: [{ action: 'complete', id: d.nodes[0].id, value: true }] }), /direct user/);
  await assert.rejects(() => hostCalls['boards.apply']({ operationId: operationId(), source: d.source, expectedRevision: d.revision, changes: [{ action: 'overview', value: { kind: 'note', note: 'unselected', content: '' } }] }), /source controls/);
  d = await handlers.get('boards:complete')({}, { operationId: operationId(), source: d.source, expectedRevision: d.revision, item: d.nodes[0].id, value: true });
  assert.equal(d.nodes[0].status, 'done');
  assert.deepEqual(Object.keys(hostCalls).sort(), ['boards.apply', 'boards.coordinate', 'boards.groups', 'boards.inspect', 'boards.list', 'boards.overview']);
});
test('restoring a removed workflow card creates a fresh requirement revision without reusing historical completion', async t => {
  const { a, id } = await setup(t, 0), runtime = a.workflows;
  const boards = new BoardService({ goals: { list: async () => [] }, vault: { isOpen: true, root: a.root, generation: 1 }, workflows: { current: async () => runtime } });
  let d = await boards.inspect({ workflow: id }); d = await mutate(boards, d, [{ action: 'addCard', title: 'A shared outcome' }]);
  const node = { ...d.nodes.at(-1) }; delete node.status;
  await runtime.prepareCredentials(id); const v = await runtime.inspect(id), slot = v.private.responsibilities.find(r => r.item === node.id);
  await runtime.declareCompletion({ operationId: operationId(), workflow: id, expectedRevision: v.plan.revision, slot: slot.id, expectedRequirementRevision: slot.revision, value: 'complete' }, { directUser: true });
  d = await boards.inspect(d.source); assert.equal(d.nodes.at(-1).status, 'done');
  d = await mutate(boards, d, [{ action: 'remove', id: node.id }]);
  d = await mutate(boards, d, [{ action: 'put', node }]);
  assert.equal(d.nodes.find(n => n.id === node.id).status, 'open');
  assert.equal(runtime.head(id).record.plan.requirements.find(r => r.id === `task_${node.id}`).revision, 2);
  assert.equal(runtime.events.size, 1, 'the verified history remains intact');
});

test('the rest of Goals reads a board in the order arranged on it', async () => {
  const { asGoalPlan } = await import('../src/renderer/js/planBoardModel.js');
  const node = (id, parent = null) => ({ id, parent, kind: 'goal', status: 'open', title: id, materials: [] });
  const plan = asGoalPlan({ key: 'p', title: 'P', source: { plan: 'p' }, own: [], nodes: [node('g'), node('c4', 'g'), node('c3', 'g')],
    board: { positions: { g: { x: 0, y: 10 }, c4: { x: 0, y: 20 }, c3: { x: 0, y: 10 } }, links: [] } });
  assert.deepEqual(plan.children[0].children.map(c => c.id), ['c3', 'c4']);
});


test('goal resources attach from the vault and outside files, persist and reject stale attachment requests', async t => {
  const { boards, goals, vault, dataDir } = await local(t);
  const { BoardMaterials } = require('../src/main/boards/materials');
  const resources = new BoardMaterials({ boards, goals, vault });
  await fs.writeFile(vault.resolve('Reading.md'), '# Reading');
  const external = path.join(dataDir, 'Evidence.pdf'); await fs.writeFile(external, 'pdf fixture');
  let d = await boards.create(); d = await mutate(boards, d, [{ action: 'addCard', title: 'Read' }]);
  const id = d.nodes[0].id, input = { source: d.source, item: id, expectedRevision: d.revision, operationId: operationId() };
  d = await resources.attach(input, [vault.resolve('Reading.md'), external, dataDir]);
  assert.equal(d.nodes[0].materials.length, 2);
  assert.ok(d.nodes[0].materials.some(m => m.reference === 'Reading.md'));
  assert.ok(d.nodes[0].materials.some(m => m.reference.startsWith('attachment_')));
  assert.ok(!JSON.stringify(d.nodes).includes(external), 'absolute outside paths stay private in main');
  const stored = await goals.raw(d.source.plan);
  assert.ok(stored.children[0].materials.some(m => m.external && m.path === external));
  await assert.rejects(resources.attach(input, [external]), /board changed/);
  d = await resources.attach({ ...input, expectedRevision: d.revision, operationId: operationId() }, [vault.resolve('Reading.md'), external]);
  assert.equal(d.nodes[0].materials.length, 2, 'choosing the same resources does not duplicate them');
  await assert.rejects(resources.attach({ ...input, expectedRevision: d.revision }, [dataDir]), /No files could be attached/);
  const restarted = new BoardService({ goals: new GoalStore(dataDir), workflows: boards.workflows, vault });
  assert.equal((await restarted.inspect(d.source)).nodes[0].materials.length, 2);
});

test('a native shared board copies dropped files into the vault and attaches portable references', async t => {
  const { a, id, members: [, peer] } = await setup(t, 1);
  const vault = new Vault(); await vault.open(a.root); t.after(() => vault.close());
  const boards = new BoardService({ goals: {}, vault, workflows: { current: async () => a.workflows } });
  const { BoardMaterials } = require('../src/main/boards/materials');
  const resources = new BoardMaterials({ boards, goals: {}, vault });
  const external = path.join(path.dirname(a.root), 'Shared evidence.pdf'); await fs.writeFile(external, 'shared PDF');
  let d = await boards.inspect({ workflow: id }); const item = d.nodes.find(n => !n.legacyAssessment).id;
  d = await resources.attach({ source: d.source, item, expectedRevision: d.revision, operationId: operationId() }, [external]);
  const m = d.nodes.find(n => n.id === item).materials.find(m => m.title === 'Shared evidence.pdf');
  assert.ok(m); assert.equal(m.reference, 'Shared evidence.pdf');
  assert.equal(await fs.readFile(vault.resolve(m.reference), 'utf8'), 'shared PDF');
  const { until } = require('./workflowSupport');
  await until(() => peer.workflows.head(id)?.record.plan.items.find(n => n.id === item)?.materials.some(v => v.reference === m.reference));
  await until(async () => (await peer.read(m.reference)) === 'shared PDF');
});
