/* Courses as data: formulas parsed (never evaluated as code), course files checked as hostile input,
   figure-question keys computed from the figure itself, answers marked without AI. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, evaluate, shown } from '../src/renderer/js/courseFormula.js';
import { figureSpec, figureJson } from '../src/renderer/js/courseFigureSpec.js';
import { checkCourse, publicCourse, questionsOf, grade, itemsOf } from '../src/renderer/js/courseFormat.js';

const sample = JSON.parse(readFileSync(new URL('../src/main/goals/sampleCourse.json', import.meta.url), 'utf8'));

test('a formula is arithmetic over the names it is given, and nothing else', () => {
  assert.equal(compile('2 + 3 * 4').at({}), 14);
  assert.equal(compile('-2^2').at({}), -4);
  assert.equal(compile('100*(1 + r/100)^t', ['r', 't']).at({ r: 10, t: 2 }).toFixed(6), '121.000000');
  assert.equal(compile('clamp(x, 0, 1) + min(2, 3) + ln(e)', ['x']).at({ x: 5 }), 4);
  assert.ok(Number.isNaN(compile('1/0').at({})), 'non-finite results are NaN, never Infinity');
  for (const bad of ['constructor', 'alert(1)', 'x; y', 'a.b', '`1`', 'r =  2', '((((1', 'max(1)', '1 2', 'Math.PI'])
    assert.throws(() => compile(bad, ['r']), Error, bad);
  assert.throws(() => compile('1+'.repeat(200) + '1'), /1–300/);
  assert.throws(() => figureSpec({ kind: 'tank', capacity: 1, level: 1, inputs: [{ name: '__proto__', min: 0, max: 1 }] }), /short name/);
  assert.throws(() => compile('('.repeat(60) + '1' + ')'.repeat(60)), /nested/);
});

test('values are derived in order, and numbers read the way a person would write them', () => {
  const spec = figureSpec({ kind: 'tank', capacity: 10, level: 's', inputs: [{ name: 'a', min: 0, max: 5, value: 2 }],
    derived: [{ name: 'b', formula: 'a*2' }, { name: 's', formula: 'b+1' }] });
  assert.equal(evaluate(spec.inputs, spec.derived, { a: 3 }).s, 7);
  assert.equal(shown(196.7151, 2), '196.72');
  assert.equal(shown(12, 2), '12');
  assert.equal(shown(-0.0001, 1), '0');
});

test('a figure is checked against its own names, and survives being stored', () => {
  assert.throws(() => figureSpec({ kind: 'balance', left: 'w', right: 1 }), /does not have/);
  assert.throws(() => figureSpec({ kind: 'script', left: 1 }), /kind must be one of/);
  assert.throws(() => figureSpec({ kind: 'plot', x: { min: 0, max: 1 }, y: { min: 0, max: 1 }, curves: [{ formula: 'x*k' }] }), /does not have/);
  const raw = sample.units[2].items[0].steps[1].figure;
  const again = figureSpec(figureJson(figureSpec(raw)));
  assert.equal(again.curves[1].compiled.at({ r: 7, t: 0, x: 10 }).toFixed(2), '196.72');
});

test('the sample course passes, and every question in it has a key the page never sees', () => {
  const course = checkCourse(sample);
  assert.equal(itemsOf(course).length, 8);
  const questions = questionsOf(course);
  assert.ok(questions.size >= 20);
  const page = JSON.stringify(publicCourse(course));
  assert.ok(!/"answer":/.test(page), 'no answer key in what the page receives');
  assert.ok(!/"explanation":/.test(page), 'no explanation before an answer');
});

test('a figure question is keyed by the figure, not by whoever wrote it', () => {
  const course = checkCourse(sample);
  const q = questionsOf(course).get('read-compound');
  assert.equal(q.answer.toFixed(2), '196.72');
  assert.equal(grade(q, '197').correct, true);
  assert.equal(grade(q, '170').correct, false);
  const written = structuredClone(sample);
  written.units[2].items[0].steps[2].question.answer = 999; // a wrong key typed in is ignored
  assert.equal(questionsOf(checkCourse(written)).get('read-compound').answer.toFixed(2), '196.72');
});

test('a “set” question is marked on where the learner left the sliders', () => {
  const q = questionsOf(checkCourse(sample)).get('level-it');
  assert.equal(grade(q, { w: 3, d: 4 }).correct, true);
  assert.equal(grade(q, { w: 2, d: 6 }).correct, true);
  assert.equal(grade(q, { w: 3, d: 3 }).correct, false);
  assert.equal(grade(q, {}).correct, false, 'untouched sliders stay where the question set them');
  assert.equal(grade(q, { w: 1e9, d: 1 }).correct, true, 'values clamp to the slider (12 × 1 = 12)');
  const impossible = structuredClone(sample);
  impossible.units[0].items[0].steps[2].question.target.equals = 1000;
  assert.throws(() => checkCourse(impossible), /no slider setting/);
});

test('choices and numbers are marked by comparison; blank is never right', () => {
  const qs = questionsOf(checkCourse(sample));
  assert.equal(grade(qs.get('half-weight'), 1).correct, true);
  assert.equal(grade(qs.get('half-weight'), '').correct, false);
  assert.equal(grade(qs.get('scale-flour'), '15/2').correct, true);
  assert.equal(grade(qs.get('scale-flour'), '').correct, false);
});

test('a hostile course file is refused with a sentence naming the field', () => {
  assert.throws(() => checkCourse({ title: 'x', units: [] }), /units must list/);
  assert.throws(() => checkCourse({ format: 'something-else', title: 'x', units: [] }), /not an Integra course/);
  const big = structuredClone(sample);
  big.units[0].items[0].steps[0].body = 'x'.repeat(5000);
  assert.throws(() => checkCourse(big), /units\[0\]\.items\[0\]\.steps\[0\]\.body/);
  const dup = structuredClone(sample);
  dup.units[1].id = 'ratios';
  assert.throws(() => checkCourse(dup), /used twice/);
});

test('a figure that would draw wrong is described in words a writer can fix', async () => {
  const { figureFaults } = await import('../src/renderer/js/courseFigureFaults.js');
  const faults = (raw) => figureFaults(figureSpec(raw));
  assert.deepEqual(faults({ kind: 'balance', left: 3, right: 3 }), []);
  assert.match(faults({ kind: 'balance', left: 50, right: 3 })[0], /left is 50/);
  assert.match(faults({ kind: 'tank', capacity: 10, level: 20 }).join(), /outside 0–10/);
  assert.match(faults({ kind: 'plot', x: { min: 0, max: 10 }, y: { min: 0, max: 1 }, curves: [{ formula: 'x*100' }] })[0], /off the board/);
  assert.match(faults({ kind: 'timeline', from: 0, to: 10, events: [{ at: 1, label: 'a' }], cursor: 20 })[0], /outside 0–10/);
  assert.match(faults({ kind: 'tank', capacity: 10, level: 'ln(a)', inputs: [{ name: 'a', min: 0, max: 1, value: 0 }], derived: [] }).join(), /outside|no number/);
});

test('cycles, trees and strata are checked like every figure, and each says what it stands for', async () => {
  const { figureFaults } = await import('../src/renderer/js/courseFigureFaults.js');
  const { catalogText } = await import('../src/renderer/js/courseFigureKinds.js');
  const tree = { kind: 'tree', use: 'phylogeny and common descent', from: 500, to: 0, unit: 'million years ago',
    nodes: [{ key: 'v', parent: null, at: 500 }, { key: 'f', label: 'Fish', parent: 'v', at: 420 }, { key: 'd', label: 'Dinosaurs', parent: 'v', at: 230, end: 66 }] };
  assert.equal(figureSpec(tree).nodes.length, 3, 'an axis may count down');
  assert.throws(() => figureSpec({ ...tree, nodes: [...tree.nodes, { key: 'b', parent: 'd', at: 40 }] }), /outside its parent's span/);
  assert.throws(() => figureSpec({ ...tree, nodes: [{ key: 'a', parent: null, at: 1 }, { key: 'b', parent: null, at: 2 }] }), /exactly one root/);
  const cycle = { kind: 'cycle', use: 'circuit of matter or money', stations: [{ label: 'Money' }, { label: 'Commodity' }, { label: 'More money', amount: -5 }] };
  assert.match(figureFaults(figureSpec(cycle)).join(), /0 or more/);
  const strata = { kind: 'strata', use: 'rock and sediment strata', layers: [{ label: 'Shale', thickness: 10 }, { label: 'Sand', thickness: 5 }], marker: 40 };
  assert.match(figureFaults(figureSpec(strata)).join(), /outside the column/);
  assert.throws(() => figureSpec({ ...strata, use: 'social classes' }), /use must be one of .*strata/);
  assert.throws(() => figureSpec({ kind: 'balance', use: 'two sides of a debate', left: 1, right: 1 }), /leave the figure out/);
  const text = catalogText();
  for (const kind of ['balance', 'tank', 'plot', 'timeline', 'cycle', 'tree', 'strata']) assert.ok(text.includes(`"${kind}"`));
  assert.match(text, /Never for: opinions, arguments/);
});
