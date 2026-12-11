import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GoalStore } from '../src/main/goals/store.js';
import { cleanCanvas } from '../src/main/goals/canvas.js';
import { personal, join } from '../src/main/goals/sharedPlans.js';
import { layout } from '../src/renderer/js/goalsLayout.js';
import { derive, points, sequence } from '../src/renderer/js/goalsModel.js';
import { assistantPlans } from '../src/main/goals/generatedPlan.js';
import { arrangeCanvas } from '../src/main/goals/canvasPlanning.js';
import { connectionPoints, connectionPath } from '../src/renderer/js/goalsCanvasRouting.js';
import { inkPath, strokeConnections, pulledPoints, attachedPoints } from '../src/renderer/js/goalsCanvasOrganic.js';

const children = () => [{ id: 'root', title: 'Study', ordered: true, status: 'open', materials: [], children: [
  { id: 'read', title: 'Read', kind: 'task', status: 'done', completedAt: 100, children: [], materials: [] },
  { id: 'quiz', title: 'Quiz', kind: 'problems', status: 'open', children: [], materials: [] },
  { id: 'next', title: 'Next', kind: 'task', status: 'open', children: [], materials: [] },
] }];
const canvas = () => ({ positions: { read: { x: -350, y: -200 }, next: { x: 800, y: 900 } }, links: [{ from: 'next', to: 'read' }] });

test('pen contact creates consecutive organic connections even across fast sampled moves', () => {
  const nodes = [{ id: 'a', x: 0, y: 0, depth: 0 }, { id: 'b', x: 300, y: 0, depth: 1 }, { id: 'c', x: 600, y: 0, depth: 1 }];
  const links = strokeConnections([{ x: 0, y: 0 }, { x: 600, y: 0 }], nodes);
  assert.deepEqual(links.map(l => [l.from, l.to]), [['a', 'b'], ['b', 'c']]);
  assert.deepEqual(links[0].fromAnchor, { x: 1, y: 0 });
  assert.deepEqual(links[0].toAnchor, { x: -1, y: 0 });
  assert.deepEqual(strokeConnections([{ x: 0, y: 80 }, { x: 600, y: 80 }], nodes), []);
  assert.deepEqual(strokeConnections([{ x: 0, y: 0 }, { x: 80, y: 80 }], nodes), []);
  const overshot = strokeConnections([{ x: -100, y: 0 }, { x: 700, y: 0 }], nodes);
  assert.deepEqual(overshot.map(l => l.points), links.map(l => l.points), 'overshoot does not add a stub beyond a contacted goal');
});

test('organic shapes keep their circle attachments when goals move and can be pulled freely', () => {
  const a = { id: 'a', x: 0, y: 0, depth: 0 }, b = { id: 'b', x: 300, y: 0, depth: 1 };
  const [link] = strokeConnections([{ x: 0, y: 0 }, { x: 100, y: 70 }, { x: 200, y: 70 }, { x: 300, y: 0 }], [a, b]);
  const d = connectionPath(a, b, [a, b], 0, link);
  assert.match(d, / Q/);
  const moved = connectionPath({ ...a, x: 50, y: -20 }, b, [a, b], 0, link);
  assert.notEqual(moved, d);
  const end = moved.split(' L').at(-1).split(' ').map(Number);
  assert(Math.hypot(end[0] - link.points.at(-1).x, end[1] - link.points.at(-1).y) < 0.00001);
  const pulled = pulledPoints(link.points, link.points[1], { x: 100, y: 120 });
  assert.deepEqual(pulled[0], link.points[0]); assert.deepEqual(pulled.at(-1), link.points.at(-1));
  assert.notDeepEqual(pulled, link.points);
  assert.equal(pulledPoints([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 50, y: 0 }, { x: 50, y: 30 }).length, 3);
});

test('assistant organic connections persist with full geometry while progression stays intact', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-organic-'));
  try {
    const store = new GoalStore(base), p = await store.save({ title: 'Organic', children: children() });
    const before = (await store.raw(p.id)).children, bridge = assistantPlans({ store, changed() {} });
    const r = (await bridge['goals.read']({ plan: p.id })).plan;
    const link = { from: 'read', to: 'next', style: 'freehand', fromAnchor: { x: 0, y: 1 }, toAnchor: { x: 0, y: -1 },
      points: [{ x: 380, y: 129 }, { x: 440, y: 200 }, { x: 380, y: 391 }], color: 'blue', width: 4 };
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, connections: [link] });
    const saved = (await bridge['goals.read']({ plan: p.id })).plan;
    const { rendered_points, ...readLink } = saved.canvas.connections[0];
    assert.deepEqual(readLink, link); assert.equal(rendered_points.length, link.points.length);
    assert.deepEqual((await new GoalStore(base).raw(p.id)).canvas.links, [link]);
    assert.deepEqual((await store.raw(p.id)).children, before);
    for (const invalid of [{ ...link, points: [{ x: Infinity, y: 0 }, { x: 1, y: 1 }] }, { ...link, fromAnchor: { x: 0, y: 0 } }])
      await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: saved.canvas_revision, connections: [invalid] }));
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('free positions and visual links survive a restart without changing progression or grading', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-canvas-'));
  try {
    const store = new GoalStore(base);
    const p = await store.save({ title: 'Study', children: children() });
    await store.update(p.id, (p) => { p.children[0].children[1].set = { problems: [{ id: 'q1', prompt: 'Pick', answer: 1 }] }; });
    const before = (await store.list())[0];
    const states = derive(before), score = points(before), order = sequence(before);
    before.canvas = canvas();
    await store.save(before);
    const after = (await new GoalStore(base).list())[0];
    assert.deepEqual(after.canvas, canvas());
    assert.deepEqual(after.children, before.children);
    assert.deepEqual(derive(after), states);
    assert.equal(points(after), score);
    assert.deepEqual(sequence(after), order);
    assert.equal((await store.raw(p.id)).children[0].children[1].set.problems[0].answer, 1);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('canvas inputs are bounded, deduplicated and pruned when goals are removed', () => {
  const input = { positions: { read: { x: Infinity, y: 1 }, quiz: { x: -200000, y: 300000 }, gone: { x: 0, y: 0 } },
    links: [{ from: 'read', to: 'read' }, { from: 'read', to: 'quiz' }, { from: 'quiz', to: 'read' }, { from: 'gone', to: 'next' }, null] };
  assert.deepEqual(cleanCanvas(input, children()), { positions: { quiz: { x: -100000, y: 100000 } }, links: [{ from: 'read', to: 'quiz' }] });
  const nodes = children();
  nodes[0].children.splice(1, 1);
  assert.deepEqual(cleanCanvas(input, nodes), { positions: {}, links: [] });
});

test('shared plans keep canvas arrangement personal and discard stale goal references', () => {
  const p = { children: children(), canvas: canvas(), shared: { root: '/vault' } };
  const mine = personal(p);
  assert.deepEqual(mine.canvas, canvas());
  const shared = { children: children() };
  const vault = { id: 'vault', name: 'Team', root: '/vault' };
  assert.deepEqual(join(structuredClone(shared), mine, vault).canvas, canvas());
  assert.deepEqual(join(structuredClone(shared), null, vault).canvas, { positions: {}, links: [] });
  shared.children[0].children.pop();
  assert.deepEqual(join(shared, mine, vault).canvas, { positions: { read: { x: -350, y: -200 } }, links: [] });
});

test('free layout bounds include negative positions and folded goals keep their saved positions', () => {
  const p = { children: children(), canvas: canvas() }, old = structuredClone(p);
  const shape = layout(p);
  assert.equal(shape.nodes.find((n) => n.id === 'read').x, -350);
  assert.ok(shape.bounds.left < -350 && shape.bounds.top < -200);
  assert.ok(shape.bounds.right > 800 && shape.bounds.bottom > 900);
  assert.deepEqual(p, old);
  assert.equal(shape.edges.length, 3);
  p.children[0].collapsed = true;
  assert.equal(layout(p).nodes.length, 1);
  p.children[0].collapsed = false;
  assert.equal(layout(p).nodes.find((n) => n.id === 'read').y, -200);
});

test('the assistant reads effective positions and edits only canvas data, refusing stale or invalid edits', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-canvas-ai-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const saved = await store.save({ title: 'Study', children: children() });
    const read = (await bridge['goals.read']({ plan: saved.id })).plan;
    assert.equal(read.branches[0].goals[0].id, 'read');
    assert.equal(Object.keys(read.canvas.positions).length, 4);
    const before = structuredClone((await store.raw(saved.id)).children);
    await bridge['goals.canvas']({ plan: saved.id, revision: read.canvas_revision,
      positions: { read: { x: -300, y: 500 } }, connections: [{ from: 'read', to: 'next' }] });
    assert.deepEqual((await store.raw(saved.id)).children, before);
    const current = (await bridge['goals.read']({ plan: saved.id })).plan;
    assert.deepEqual(current.canvas.positions.read, { x: -300, y: 500 });
    assert.deepEqual(current.canvas.connections, [{ from: 'read', to: 'next' }]);
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: read.canvas_revision, arrange: true }), /plan changed/);
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: current.canvas_revision, positions: { missing: { x: 1, y: 2 } } }), /Unknown goal/);
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: current.canvas_revision, positions: { read: { x: NaN, y: 2 } } }), /finite/);
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: current.canvas_revision,
      positions: { read: current.canvas.positions.next } }), /Positions overlap/);
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: current.canvas_revision, arrange: true }, () => { throw new Error('Session expired'); }), /expired/);
    assert.deepEqual((await store.raw(saved.id)).canvas.positions.read, { x: -300, y: 500 });
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('generated plans use symmetric depth columns and centered parents even when model positions are irregular', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-symmetric-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const goal = (title, children = []) => ({ title, detail: '', kind: 'task', offset_days: 7,
      sources: [], children, position: { x: 40, y: 0 } });
    const made = { title: 'Launch', summary: '', branches: ['Venue', 'Volunteers'].map(title =>
      ({ title, summary: '', position: { x: 999, y: -123 }, goals: [goal('Prepare', [goal('A'), goal('B')]), goal('Finish')] })) };
    const saved = await bridge['goals.create']({ plan: made, request: 'Launch' });
    const p = await store.raw(saved.id), before = structuredClone(p.children);
    const shape = layout(p), at = new Map(shape.nodes.map(n => [n.id, n]));
    for (const n of shape.nodes) {
      assert.equal(n.x, 100 + n.depth * 280);
      if (n.node.children.length) assert.equal(n.y, (at.get(n.node.children[0].id).y + at.get(n.node.children.at(-1).id).y) / 2);
    }
    const read = (await bridge['goals.read']({ plan: p.id })).plan;
    await bridge['goals.canvas']({ plan: p.id, revision: read.canvas_revision, arrange: true });
    assert.deepEqual((await store.raw(p.id)).canvas.positions, p.canvas.positions);
    assert.deepEqual((await store.raw(p.id)).children, before);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('visual connections use orthogonal gutters without crossing intervening medallions or labels', () => {
  const nodes = [
    { id: 'a', x: 100, y: 100, depth: 1 }, { id: 'b', x: 660, y: 740, depth: 1 },
    { id: 'middle', x: 380, y: 420, depth: 1 }, { id: 'blocked', x: 100, y: 420, depth: 1 },
  ];
  const points = connectionPoints(nodes[0], nodes[1], nodes);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    assert(a.x === b.x || a.y === b.y, 'route segments are orthogonal');
    for (const n of nodes) {
      if ((i === 1 && n.id === 'a') || (i === points.length - 1 && n.id === 'b')) continue;
      const cross = a.x === b.x
        ? a.x > n.x - 94 && a.x < n.x + 94 && Math.max(a.y, b.y) > n.y - 42 && Math.min(a.y, b.y) < n.y + 82
        : a.y > n.y - 42 && a.y < n.y + 82 && Math.max(a.x, b.x) > n.x - 94 && Math.min(a.x, b.x) < n.x + 94;
      assert.equal(cross, false, 'route clears ' + n.id);
    }
  }
  const before = connectionPath(nodes[0], nodes[1], nodes);
  assert.match(before, / Q/);
  assert.doesNotMatch(before, /NaN|Infinity| C/);
  nodes[1].x = -400;
  assert.notEqual(connectionPath(nodes[0], nodes[1], nodes), before);
});

test('generated layouts repair overlapping proposals and preserve deliberate readable positions', async () => {
  const plan = { children: children(), canvas: { positions: { read: { x: 0, y: 0 }, quiz: { x: 0, y: 0 } }, links: [] } };
  const repaired = await arrangeCanvas(plan, { usePositions: true });
  const positions = Object.values(repaired.positions);
  for (let i = 0; i < positions.length; i++) for (let j = i + 1; j < positions.length; j++) {
    assert(Math.abs(positions[i].x - positions[j].x) >= 190 || Math.abs(positions[i].y - positions[j].y) >= 120);
  }
  plan.canvas.positions = { read: { x: -500, y: 500 } };
  assert.deepEqual((await arrangeCanvas(plan, { usePositions: true })).positions.read, { x: -500, y: 500 });
});

test('explicit ports produce a straight vertical connection instead of a side gutter', () => {
  const a = { id: 'a', x: 200, y: 100, depth: 1 }, b = { id: 'b', x: 200, y: 500, depth: 1 };
  const link = { fromSide: 'bottom', toSide: 'top', style: 'straight' };
  assert.equal(connectionPath(a, b, [a, b], 0, link), 'M200 129 L200 471');
  assert.match(connectionPath(a, b, [a, b], 0, { ...link, style: 'curved' }), /^M200 129 C200 /);
  assert.equal(connectionPath(a, b, [a, b], 0, { ...link, style: 'elbow' }), 'M200 129 L200 471');
  assert.equal(connectionPath(a, b, [a, b], 0, { ...link, waypoints: [{ x: 320, y: 300 }] }), 'M200 129 L320 300 L200 471');
  b.x = 300;
  assert.equal(connectionPath(a, b, [a, b], 0, link), 'M200 129 L300 471');
});

test('geometry survives saving, shared personal layouts, and arrangement; removed tree paths are pruned', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-routes-'));
  try {
    const store = new GoalStore(base);
    const geometry = { fromSide: 'bottom', toSide: 'top', style: 'straight', waypoints: [{ x: -500, y: 1100 }] };
    const p = await store.save({ title: 'Study', children: children(), canvas: {
      positions: {}, links: [{ from: 'read', to: 'next', ...geometry }], routes: [{ from: 'root', to: 'quiz', ...geometry }],
    } });
    const after = (await new GoalStore(base).list())[0];
    assert.deepEqual(after.canvas, p.canvas);
    assert.deepEqual(personal(after).canvas, p.canvas);
    assert.deepEqual((await arrangeCanvas(after)).routes, p.canvas.routes);
    assert(layout(after).bounds.left <= -524 && layout(after).bounds.bottom >= 1124);
    after.children[0].children.splice(1, 1);
    assert.equal(cleanCanvas(after.canvas, after.children).routes, undefined);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('assistant updates connection geometry and tree routes without duplicating links or changing progression', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-routes-ai-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const p = await store.save({ title: 'Study', children: children(), canvas: canvas() });
    const before = structuredClone((await store.raw(p.id)).children);
    const read = async () => (await bridge['goals.read']({ plan: p.id })).plan;
    let r = await read();
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision,
      connections: [{ from: 'next', to: 'read', fromSide: 'top', toSide: 'bottom', style: 'straight' }],
      routes: [{ from: 'root', to: 'quiz', style: 'elbow', waypoints: [{ x: -400, y: 800 }] }] });
    r = await read();
    assert.equal(r.canvas.connections.length, 1);
    assert.equal(r.canvas.connections[0].fromSide, 'top');
    assert.equal(r.canvas.routes[0].style, 'elbow');
    assert.deepEqual((await store.raw(p.id)).children, before);
    for (const bad of [{ fromSide: 'sideways' }, { style: 'random' }, { waypoints: [{ x: NaN, y: 2 }] },
      { waypoints: Array.from({ length: 21 }, () => ({ x: 0, y: 0 })) }])
      await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision,
        connections: [{ from: 'next', to: 'read', ...bad }] }));
    await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision,
      routes: [{ from: 'read', to: 'next', style: 'straight' }] }), /parent-to-child/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('ink persists as personal presentation and assistant can read, update and remove it without changing goals', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-ink-ai-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const p = await store.save({ title: 'Canvas', children: children() }), before = (await store.raw(p.id)).children;
    const read = async () => (await bridge['goals.read']({ plan: p.id })).plan;
    const stroke = { id: 'spiral-outline', points: [{ x: -400, y: 500 }, { x: -300, y: 650 }, { x: -200, y: 500 }], color: 'blue', width: 3 };
    let r = await read();
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, drawings: [stroke], routes: [{ from: 'root', to: 'quiz', hidden: true }] });
    r = await read();
    assert.deepEqual(r.canvas.drawings[0].points, stroke.points);
    assert.deepEqual(r.canvas.drawings[0].bounds, { left: -400, right: -200, top: 500, bottom: 650 });
    assert.equal(r.canvas.routes[0].hidden, true);
    const saved = (await new GoalStore(base).list())[0];
    assert.deepEqual(personal(saved).canvas.drawings, [stroke]);
    assert.deepEqual((await arrangeCanvas(saved)).drawings, [stroke]);
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, drawings: [{ ...stroke, color: 'accent' }] });
    r = await read(); assert.equal(r.canvas.drawings.length, 1); assert.equal(r.canvas.drawings[0].color, 'accent');
    await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, drawings: [{ ...stroke, points: [{ x: Infinity, y: 0 }, { x: 1, y: 1 }] }] }), /finite/);
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, remove_drawings: [{ id: stroke.id }] });
    assert.deepEqual((await read()).canvas.drawings, []);
    assert.deepEqual((await store.raw(p.id)).children, before);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('freehand strokes are bounded and curved links interpolate manually dragged bends', () => {
  const p = cleanCanvas({ drawings: [{ id: 'd1', points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 10 }], width: 99, color: 'unsafe' },
    { id: 'bad', points: [{ x: NaN, y: 0 }] }] }, []);
  assert.equal(p.drawings.length, 1); assert.equal(p.drawings[0].width, 12); assert.equal(p.drawings[0].color, 'muted');
  assert.match(inkPath(p.drawings[0].points), / Q/);
  const a = { x: 0, y: 0, depth: 1 }, b = { x: 0, y: 600, depth: 1 };
  const d = connectionPath(a, b, [a, b], 0, { style: 'curved', waypoints: [{ x: 300, y: 300 }] });
  assert.equal((d.match(/ C/g) || []).length, 2); assert.match(d, /300 300 C/);
});

test('background choices persist through assistant edits and arrangement without changing goals', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-background-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const saved = await store.save({ title: 'Backgrounds', children: children(), canvas: canvas() });
    const original = structuredClone((await store.raw(saved.id)).children);
    let read = (await bridge['goals.read']({ plan: saved.id })).plan;
    assert.equal(read.canvas.background, 'plain');
    for (const background of ['dots', 'grid', 'plain']) {
      await bridge['goals.canvas']({ plan: saved.id, revision: read.canvas_revision, background, arrange: true });
      read = (await bridge['goals.read']({ plan: saved.id })).plan;
      assert.equal(read.canvas.background, background);
      const raw = await store.raw(saved.id);
      assert.deepEqual(raw.children, original);
      assert.equal(raw.canvas.background || 'plain', background);
    }
    await assert.rejects(bridge['goals.canvas']({ plan: saved.id, revision: read.canvas_revision, background: 'invalid' }), /Background/);
    assert.equal((await store.raw(saved.id)).canvas.background, undefined);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('assistant colors round-trip for every connector style and goals without changing progression', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-colors-'));
  try {
    const store = new GoalStore(base), bridge = assistantPlans({ store });
    const p = await store.save({ title: 'Colors', children: children() }), original = (await store.raw(p.id)).children;
    const read = async () => (await bridge['goals.read']({ plan: p.id })).plan;
    for (const [i, style] of ['straight', 'curved', 'elbow', 'auto', 'freehand'].entries()) {
      const r = await read(), color = ['purple', 'green', '#18AbCd', 'blue', '#ff8855'][i];
      await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, nodeColors: { root: color, quiz: '#112233' },
        connections: [{ from: 'read', to: 'next', style, color, ...(style === 'freehand' ? { points: [{ x: 0, y: 0 }, { x: 200, y: 300 }] } : {}) }],
        routes: [{ from: 'root', to: 'quiz', color }],
        drawings: [{ id: 'ink', color, points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] }] });
      const updated = await read();
      assert.equal(updated.canvas.nodeColors.root, color); assert.equal(updated.canvas.connections[0].color, color);
      assert.equal(updated.canvas.routes[0].color, color); assert.equal(updated.canvas.drawings[0].color, color);
      assert.deepEqual((await new GoalStore(base).raw(p.id)).children, original);
      assert.equal((await arrangeCanvas(await store.raw(p.id))).nodeColors.root, color);
      assert.equal(personal(await store.raw(p.id)).canvas.nodeColors.quiz, '#112233');
    }
    let r = await read();
    for (const invalid of ['#abc', 'red', 'url(http://bad)', 123]) {
      await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, nodeColors: { root: invalid } }), /Goal color/);
      await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, routes: [{ from: 'root', to: 'quiz', color: invalid }] }), /connection color/);
    }
    await assert.rejects(bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, nodeColors: { missing: 'blue' } }), /Unknown goal/);
    await bridge['goals.canvas']({ plan: p.id, revision: r.canvas_revision, nodeColors: { root: null, quiz: null } });
    r = await read(); assert.deepEqual(r.canvas.nodeColors, {}); assert.equal((await store.raw(p.id)).canvas.nodeColors, undefined);
    assert.deepEqual((await store.raw(p.id)).children, original);
    assert.deepEqual(cleanCanvas({ nodeColors: { root: '#123456', missing: 'purple', quiz: 'url(no)' } }, children()).nodeColors, { root: '#123456' });
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
