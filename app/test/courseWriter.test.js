'use strict';
/* A course written by AI is checked by Integra before anyone takes it: faulty units go back with
   their faults, quotes must be the material's own words, and a key a second reading disputes is
   left out — each said in the course's notes. A model on this computer is not asked to write one. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CourseStore } = require('../src/main/goals/courses.js');
const { courseWriter } = require('../src/main/goals/courseWriter.js');

const beam = (left) => ({ kind: 'balance', use: 'equation', inputs: [{ name: 'w', label: 'Weight', min: 0, max: 12, step: 1, value: 1 }],
  derived: [{ name: 'lean', formula: `w*4 - ${left}*4` }], left, right: 'w' });
const unit = (title, { left = 3, quote = 'Value is labour.', choiceKey = 1 } = {}) => ({ title, summary: 's', items: [
  { kind: 'lesson', title: `${title} lesson`, minutes: 4, steps: [
    { type: 'read', body: 'Read this.' },
    { type: 'quote', text: quote, source: 'Notes' },
    { type: 'figure', figure: beam(left), task: 'Move it.' },
    { type: 'check', question: { id: 'clash', type: 'choice', prompt: 'Pick one.', choices: ['a', 'b', 'c'], answer: choiceKey, explanation: 'b.' } }] },
  { kind: 'practice', title: `${title} practice`, questions: [
    { id: 'clash', type: 'numeric', prompt: 'Two and two?', answer: 4, explanation: 'Four.' },
    { type: 'choice', prompt: 'Which?', choices: ['x', 'y'], answer: 0, explanation: 'x.' },
    { type: 'set', prompt: 'Level it.', figure: beam(left), at: { w: 0 }, target: { value: 'lean', equals: 0, tolerance: 0 }, explanation: 'Even.' }] }] });

function fakeEngine(script, settings = { provider: 'openai-compatible', model: 'big-model' }) {
  const calls = [];
  return { calls, settings: async () => ({ settings }),
    request: async (op, msg) => { calls.push({ op, msg }); return script(op, msg, calls); } };
}
const sources = [{ name: 'Notes', text: 'In this text, Value is labour. And more.' }];
const fresh = async () => new CourseStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-writer-')));

test('a faulty unit goes back with its faults; untrue quotes and disputed keys are left out, and said so', async () => {
  const store = await fresh();
  const engine = fakeEngine((op, msg) => {
    if (op === 'courses.outline') return { outline: { title: 'Value', summary: 'On value.', subject: 'Economics', level: 'Intro',
      units: [{ title: 'One', summary: '', lessons: [{ title: 'L' }], practice: 'P', sources: [] }, { title: 'Two', summary: '', lessons: [{ title: 'L' }], practice: 'P', sources: [] }] } };
    if (op === 'courses.unit' && msg.unit.title === 'One') {
      if (msg.repair) {
        assert.match(msg.repair.faults[0], /no slider setting brings lean to 0/);
        return { unit: unit('One'), reply: '{}' };
      }
      return { unit: unit('One', { left: 50 }), reply: '{"bad":true}' };
    }
    if (op === 'courses.unit') return { unit: unit('Two', { quote: 'Value is whatever I say.' }), reply: '{}' };
    if (op === 'courses.review') {
      const figure=JSON.parse(msg.figures[0].shows);
      assert.equal(figure.left.formula ?? figure.left, '3');
      assert.equal(figure.derived[0].formula,'w*4 - 3*4','review sees the actual mechanical relationship');
      return { answers: msg.questions.map((q) => ({ id: q.id, answer: q.prompt === 'Which?' ? 1 : q.type === 'choice' ? 1 : 4, sure: true })) };
    }
    throw new Error(op);
  });
  const said = [];
  const summary = await courseWriter({ engine, store, material: async () => sources }).write({ request: 'Value', sources: [] }, (t) => said.push(t));
  const { course } = await store.open(summary.id);
  assert.equal(course.units.length, 2);
  assert.equal(engine.calls.filter((c) => c.op === 'courses.unit' && c.msg.repair).length, 1, 'one correction, for the faulty unit');
  const steps = course.units.map((u) => u.items[0].steps.map((s) => s.type).join(','));
  assert.deepEqual(steps, ['read,quote,figure,check', 'read,figure,check'], 'the quote the material does not contain is gone');
  assert.ok(course.units.every((u) => u.items[1].questions.length === 2), 'the disputed “Which?” is left out of both sets');
  assert.ok(course.notes.some((n) => /quote/.test(n)) && course.notes.some((n) => /2 questions were left out: checked again without its key/.test(n)));
  assert.equal(course.author, 'Written with big-model');
  assert.ok(said.includes('Checking 6 answer keys and 4 figures'));
  const ids = JSON.stringify(course).match(/"id":"[^"]+"/g);
  assert.equal(new Set(ids).size, ids.length, 'the model’s repeated ids were replaced with Integra’s own');
});

test('a unit that stays faulty is left out after three corrections; too few units is an error', async () => {
  const store = await fresh();
  const engine = fakeEngine((op) => {
    if (op === 'courses.outline') return { outline: { title: 'X', units: [{ title: 'Bad', lessons: [{ title: 'L' }], sources: [] }, { title: 'Good', lessons: [{ title: 'L' }], sources: [] }] } };
    if (op === 'courses.unit') return { unit: { title: 'Bad', items: [{ kind: 'practice', title: 'P', questions: [{ type: 'choice', prompt: 'q', choices: ['a'], answer: 0 }] }] }, reply: '{}' };
    return { answers: [] };
  });
  await assert.rejects(courseWriter({ engine, store, material: async () => [] }).write({ request: 'x' }), /could not be written: “Bad” was left out/);
  assert.equal(engine.calls.filter((c) => c.op === 'courses.unit').length, 8, 'each unit: one try and three corrections');
});

test('a model on this computer is told plainly that writing needs a large model', async () => {
  const writer = courseWriter({ engine: fakeEngine(() => null, { provider: 'local', model: 'qwen' }), store: await fresh(), material: async () => [] });
  assert.equal((await writer.available()).ok, false);
  await assert.rejects(writer.write({ request: 'x' }), /needs a large model/);
});

test('a figure that only borrows a picture is taken out, with its questions, and said so', async () => {
  const store = await fresh();
  const engine = fakeEngine((op, msg) => {
    if (op === 'courses.outline') return { outline: { title: 'Debates', units: [{ title: 'One', lessons: [{ title: 'L' }], sources: [] }, { title: 'Two', lessons: [{ title: 'L' }], sources: [] }] } };
    if (op === 'courses.unit') {
      assert.match(msg.catalog, /"strata"[\s\S]*Never for: social classes/);
      return { unit: unit(msg.unit.title, { quote: 'Value is labour.' }), reply: '{}' };
    }
    return { answers: msg.questions.map((q) => ({ id: q.id, answer: q.type === 'choice' ? (q.prompt === 'Which?' ? 0 : 1) : 4, sure: true })),
      figures: msg.figures.map((f) => ({ id: f.id, fits: !f.lesson.startsWith('One'), why: 'a debate has no weights' })) };
  });
  const summary = await courseWriter({ engine, store, material: async () => sources }).write({ request: 'x' });
  const { course } = await store.open(summary.id);
  const [one, two] = course.units;
  assert.deepEqual(one.items[0].steps.map((s) => s.type), ['read', 'quote', 'check'], 'the unfit figure step is gone');
  assert.ok(!one.items[1].questions.some((q) => q.type === 'set'), 'and the question that needed it');
  assert.ok(two.items[0].steps.some((s) => s.type === 'figure'), 'a fitting figure stays');
  assert.ok(course.notes.some((n) => /2 figures were taken out .*debate has no weights/.test(n)));
});

test('a written figure must say what it stands for, from its kind’s own list', async () => {
  const { unitFaults, withoutIds } = require('../src/main/goals/courseWriter.js');
  const bare = withoutIds(unit('U'));
  delete bare.items[0].steps[2].figure.use;
  assert.match((await unitFaults(bare, 0)).join(), /use is missing/);
  const misused = withoutIds(unit('U'));
  misused.items[0].steps[2].figure.use = 'two sides of a debate';
  assert.match((await unitFaults(misused, 0)).join(), /use must be one of .*leave the figure out/);
});

test('every fault in a unit goes back at once, each named where it is', async () => {
  const { unitFaults, withoutIds } = require('../src/main/goals/courseWriter.js');
  const bad = withoutIds(unit('U'));
  bad.items[0].steps[0].body = '';
  bad.items[0].steps[2].figure.kind = 'pie';
  bad.items[1].questions[1].answer = 7;
  const faults = await unitFaults(bad, 0);
  assert.deepEqual(faults.map((f) => f.split(' ')[0]), ['items[0].steps[0].body', 'items[0].steps[2].figure.kind', 'items[1].questions[1].answer']);
});
