// Goals as data: derived states, progress stages, points, streaks, the agenda, and the map's layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  derive, stage, planProgress, points, pointsFor, level, streak, agenda, attention, dueText,
  newGoal, moveGoal, removeGoal, find, setStatus, sequence, placeGoal, liftGoal,
} from '../src/renderer/js/goalsModel.js';
import { layout, ROW } from '../src/renderer/js/goalsLayout.js';

const NOW = new Date(2026, 9, 1, 12, 0).getTime();
const g = (id, extra = {}) => ({ ...newGoal(id), id, ...extra });

function plan() {
  return { id: 'p', title: 'Plan', children: [
    g('b1', { ordered: true, children: [
      g('a', { status: 'done', completedAt: NOW - 86400000 }),
      g('b', { due: '2026-09-30' }),
      g('c', { due: '2026-10-05', children: [g('c1'), g('c2', { status: 'done', completedAt: NOW })] }),
    ] }),
    g('b2', { children: [g('d', { status: 'failed' }), g('e', { due: '2026-10-01T18:00' })] }),
  ] };
}

test('overdue, locked and next are derived, never stored', () => {
  const d = derive(plan(), NOW);
  assert.equal(d.get('b').overdue, true);
  assert.equal(d.get('c').locked, true);               // b is still open in an ordered branch
  assert.equal(d.get('c1').locked, true);              // and so is everything under c
  assert.equal(d.get('e').locked, false);              // b2 is not ordered, and a failed goal holds nothing back
  assert.equal(d.get('b').next, true);                 // the earliest open, unlocked goal
  assert.equal(d.get('c').progress, 0.5);
  assert.equal(d.get('b1').progress, 0.5);             // (1 + 0 + 0.5) / 3
});

test('progress stages read for any kind of goal', () => {
  assert.deepEqual([0, 0.2, 0.5, 0.85, 1].map(stage), ['Not started', 'Underway', 'Halfway', 'Nearly there', 'Complete']);
  assert.equal(planProgress(plan()), 0.25);
});

test('points: a pass after a fail earns half, a finished branch a bonus', () => {
  const pass = { status: 'done', kind: 'problems', attempts: [{ pass: true, score: 9, total: 10 }] };
  const retook = { ...pass, attempts: [{ pass: false, score: 2, total: 10 }, { pass: true, score: 10, total: 10 }] };
  assert.equal(pointsFor(pass), 28);
  assert.equal(pointsFor(retook), 15);
  assert.equal(pointsFor({ status: 'done', kind: 'milestone' }), 25);
  const p = plan();
  assert.equal(points(p), 20);
  for (const n of p.children[1].children) n.status = 'done';
  assert.equal(points(p), 20 + 20 + 20);
  assert.deepEqual(level(0), { level: 1, into: 0, span: 50 });
  assert.deepEqual(level(160), { level: 3, into: 10, span: 150 });
});

test('a streak counts days in a row, and today not yet done does not break it', () => {
  const p = plan();
  assert.equal(streak(p, NOW), 2);
  assert.equal(streak(p, NOW + 86400000), 2);
  assert.equal(streak(p, NOW + 3 * 86400000), 0);
});

test('the agenda groups open, dated goals; the bulb counts what wants attention', () => {
  const a = agenda([plan()], NOW);
  assert.deepEqual(a.overdue.map((i) => i.node.id), ['b']);
  assert.deepEqual(a.today.map((i) => i.node.id), ['e']);
  assert.deepEqual(a.week.map((i) => i.node.id), ['c']);
  assert.equal(attention([plan()], NOW), 2);
});

test('dates in words', () => {
  assert.equal(dueText('2026-10-01', NOW), 'Today');
  assert.equal(dueText('2026-10-02', NOW), 'Tomorrow');
  assert.equal(dueText('2026-09-29', NOW), '2 days overdue');
  assert.equal(dueText('', NOW), '');
});

test('editing: move, remove, and status stamps', () => {
  const p = plan();
  assert.equal(moveGoal(p, 'b', -1), true);
  assert.deepEqual(p.children[0].children.map((n) => n.id), ['b', 'a', 'c']);
  assert.equal(moveGoal(p, 'b', -1), false);
  assert.equal(removeGoal(p, 'c1'), true);
  assert.equal(find(p, 'c1'), null);
  const node = find(p, 'e').node;
  setStatus(node, 'done', 5);
  assert.equal(node.completedAt, 5);
  setStatus(node, 'failed');
  assert.equal(node.completedAt, null);
  assert.match(newGoal().id, /^[a-z0-9]{4,16}$/);
});

test('the layout puts a parent level with the middle of its children, one band per branch', () => {
  const { nodes, edges, bands } = layout(plan());
  const at = Object.fromEntries(nodes.map((n) => [n.id, n]));
  assert.equal(at.c.y, (at.c1.y + at.c2.y) / 2);
  assert.equal(at.c1.x - at.c.x, at.c.x - at.b1.x);
  assert.ok(at.d.y > at.c2.y + ROW - 1);              // the second band starts below the first, with a gap
  assert.equal(bands.length, 2);
  assert.equal(edges.length, 7);
  const p = plan();
  p.children[0].children[2].collapsed = true;
  const folded = layout(p);
  assert.equal(folded.nodes.find((n) => n.id === 'c').hidden, 2);
  assert.equal(folded.nodes.some((n) => n.id === 'c1'), false);
});

test('the sequence: next first, then what each finished goal unlocks, branches after their goals', () => {
  const p = plan();
  // b is overdue; e is dated sooner than anything left in b1; a branch comes after its sub-goals.
  assert.deepEqual(sequence(p, NOW), ['b', 'e', 'c1', 'c', 'b1', 'b2']);
  assert.equal(find(p, 'b').node.status, 'open');       // worked out on a copy
  assert.deepEqual(sequence({ children: [g('x', { status: 'done' })] }, NOW), []);
  assert.deepEqual(sequence(null, NOW), []);
});

test('placing a goal moves it with everything under it, and refuses loops and no-ops', () => {
  const p = plan(), ids = (list) => list.map((n) => n.id);
  const done = find(p, 'c2').node;
  assert.equal(placeGoal(p, 'c', 'b2', 0), true);
  assert.deepEqual(ids(find(p, 'b2').node.children), ['c', 'd', 'e']);
  assert.deepEqual(ids(find(p, 'c').node.children), ['c1', 'c2']);
  assert.equal(find(p, 'c2').node, done, 'statuses travel untouched');
  assert.equal(placeGoal(p, 'b2', 'c1'), false, 'never under one of its own sub-goals');
  assert.equal(placeGoal(p, 'c', 'c'), false);
  assert.equal(placeGoal(p, 'c', 'b2', 0), false, 'already there');
  // Within one list the index is the gap the drop line showed, before the goal left it.
  assert.equal(placeGoal(p, 'c', 'b2', 3), true);
  assert.deepEqual(ids(find(p, 'b2').node.children), ['d', 'e', 'c']);
  find(p, 'b1').node.collapsed = true;
  assert.equal(placeGoal(p, 'e', 'b1'), true);
  assert.equal(find(p, 'b1').node.collapsed, false, 'a branch that receives a goal opens to show it');
  assert.equal(placeGoal(p, 'b', null, 0), true);
  assert.deepEqual(ids(p.children), ['b', 'b1', 'b2']);
});

test('lifting a goal makes it the step after the goal that held it', () => {
  const p = plan(), ids = (list) => list.map((n) => n.id);
  assert.equal(liftGoal(p, 'c1'), true);
  assert.deepEqual(ids(find(p, 'b1').node.children), ['a', 'b', 'c', 'c1']);
  assert.equal(liftGoal(p, 'a'), true);
  assert.deepEqual(ids(p.children), ['b1', 'a', 'b2']);
  assert.equal(liftGoal(p, 'b1'), false, 'a top-level goal has nowhere to go');
});
