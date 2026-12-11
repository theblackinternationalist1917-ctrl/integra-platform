'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CourseStore } = require('../src/main/goals/courses');
const { DynamicLearning } = require('../src/main/curricula/learning');

const sample = async () => JSON.parse(await fs.readFile(path.join(__dirname, '../src/main/goals/sampleCourse.json'), 'utf8'));
const DYNAMIC_LESSON = { kind: 'lesson', approach: 'dynamic', title: 'Stocks and flows', minutes: 10, aim: 'Track an amount as it flows in and out',
  ideas: [{ id: 'i1', text: 'Inflow adds to the stock.', example: 'A tank gets 5 litres a minute.' }, { id: 'i2', text: 'Outflow takes away from it.' }],
  checks: [{ type: 'numeric', prompt: 'A tank holds 10 L and gains 5 L. How much now?', answer: 15, idea: 'i1' },
    { type: 'choice', prompt: 'Inflow does what to a stock?', choices: ['Adds to it', 'Takes from it', 'Nothing'], answer: 0, idea: 'i1' },
    { type: 'numeric', prompt: 'A tank holds 10 L and loses 4 L. How much now?', answer: 6, idea: 'i2' }],
  misconceptions: ['Thinking a flow is the same as a stock.'] };
const DYNAMIC_SET = { kind: 'practice', approach: 'dynamic', title: 'Practice: rates', aim: 'Use stocks and flows', count: 2,
  bank: [{ type: 'numeric', prompt: '3 in, 1 out, start 2?', answer: 4 }, { type: 'numeric', prompt: '5 in, start 5?', answer: 10 }, { type: 'numeric', prompt: '2 out, start 9?', answer: 7 }],
  written: [{ prompt: 'Explain the difference between a stock and a flow.', rubric: 'A stock is an amount; a flow changes it.', answer: 'A stock is how much there is; a flow is how fast it changes.' }] };

function engine(script = {}) {
  const calls = [];
  return { calls, async request(op, payload) {
    calls.push({ op, payload });
    if (op === 'courses.capabilities') return { learning: 1, dynamic: 1 };
    if (script[op]) return script[op](payload);
    if (op === 'learning.turn') return { text: `Tutor ${payload.move}` };
    if (op === 'learning.hint') return { text: 'Think about what is added.' };
    if (op === 'learning.assess') return { verdict: 'meets', sure: true, feedback: 'Clear.', missing: [] };
    throw new Error(`unexpected ${op}`);
  } };
}
async function setup(t, { ai = true, script } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-dynamic-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new CourseStore(dir), course = await sample();
  course.mode = 'dynamic'; course.id = 'dyn';
  course.units[1].items = [DYNAMIC_LESSON, DYNAMIC_SET];
  await store.add(course);
  const e = engine(script);
  const learning = new DynamicLearning({ engine: e, available: async () => (ai ? { ok: true, model: 'Fake tutor' } : { ok: false, reason: 'No model chosen' }), personal: store, shared: null });
  return { store, learning, engine: e, where: { course: 'dyn' } };
}

test('a lesson AI teaches is run by Integra: predict, teach, check, repair, wrap — keys never reach the page', async t => {
  const { store, learning, engine: e, where } = await setup(t);
  let s = await learning.lesson(where, 'rates-1');
  // Two checks for the first idea: one is asked before teaching, to find where understanding ends.
  assert.equal(s.turns.at(-1).role, 'check');
  assert.equal(s.turns.at(-1).question.answer, undefined, 'the page never receives a key');
  s = await learning.lesson(where, 'rates-1', { type: 'answer', response: '12', sure: true, reasoning: 'I guessed' });
  assert.deepEqual(s.turns.filter((t) => t.role === 'tutor').map((t) => t.move), ['teach']);
  assert.equal(e.calls.find((c) => c.op === 'learning.turn').payload.learner[0].answer, '12');
  s = await learning.lesson(where, 'rates-1', { type: 'answer', response: 0, sure: false });
  assert.equal(s.turns.filter((t) => t.role === 'tutor').at(-1).move, 'repair', 'an unsure answer gets a repair');
  assert.equal(s.turns.at(-1).assisted, true, 'the re-check after a repair is assisted');
  // Both of the idea's checks are used; the re-check asks the first again.
  s = await learning.lesson(where, 'rates-1', { type: 'answer', response: '15', sure: true });
  s = await learning.lesson(where, 'rates-1', { type: 'ask', text: 'Is a bank balance a stock?' });
  assert.equal(s.turns.at(-1).move, 'answer');
  assert.equal(s.turns.at(-2).role, 'learner');
  // The second idea has one check: taught first, then checked.
  s = await learning.lesson(where, 'rates-1', { type: 'open' });
  s = await learning.lesson(where, 'rates-1', { type: 'answer', response: '6', sure: true });
  assert.equal(s.done, true);
  assert.equal(s.turns.filter((t) => t.role === 'tutor').at(-1).move, 'wrap');
  assert.ok((await store.progress('dyn')).lessons['rates-1'].done, 'finishing the session finishes the lesson');
  const record = await store.learning('dyn');
  assert.deepEqual(record.evidence.map((x) => [x.correct, x.sure === false, !!x.assisted]), [[false, false, false], [true, true, false], [true, false, true], [true, false, false]]);
  assert.ok(e.calls.filter((c) => c.op === 'learning.turn').every((c) => !JSON.stringify(c.payload).includes('"answer":15')), 'turns are worded without keys being sent for teaching');
});

test('without AI the lesson still runs, in its own words', async t => {
  const { learning, where } = await setup(t, { ai: false });
  let s = await learning.lesson(where, 'rates-1');
  s = await learning.lesson(where, 'rates-1', { type: 'answer', response: '15', sure: true });
  const teach = s.turns.find((t) => t.move === 'teach');
  assert.equal(teach.by, null);
  assert.match(teach.text, /Inflow adds to the stock/);
  await assert.rejects(() => learning.lesson(where, 'rates-1', { type: 'hint' }), /No model chosen/);
});

test('a hint that gives the answer away is refused; a hinted answer is assisted', async t => {
  const { learning, where } = await setup(t, { script: { 'learning.hint': () => ({ text: 'It is 15 litres.' }) } });
  await learning.lesson(where, 'rates-1');
  await assert.rejects(() => learning.lesson(where, 'rates-1', { type: 'hint' }), /giving the answer away/);
  const ok = await setup(t);
  await ok.learning.lesson(ok.where, 'rates-1');
  const s = await ok.learning.lesson(ok.where, 'rates-1', { type: 'hint' });
  assert.equal(s.turns.at(-1).move, 'hint');
  await ok.learning.lesson(ok.where, 'rates-1', { type: 'answer', response: '15', sure: true });
  assert.equal((await ok.store.learning('dyn')).evidence[0].assisted, true);
});

test('practice is shaped for the learner; written answers are assessed with doubt kept, or kept to assess later, and can be disputed', async t => {
  const { store, learning, where } = await setup(t, { ai: false });
  let set = await learning.practice(where, 'rates-2');
  assert.equal(set.questions.length, 2);
  assert.ok(set.questions.every((q) => q.answer === undefined) && set.prompt.rubric === undefined, 'no keys or rubrics reach the page');
  const answers = Object.fromEntries(set.questions.map((q) => [q.id, String({ 'rates-2-q1': 4, 'rates-2-q2': 10, 'rates-2-q3': 7 }[q.id])]));
  set = await learning.practice(where, 'rates-2', { type: 'submit', answers: { ...answers, [set.prompt.id]: 'A stock is an amount; a flow changes it.' } });
  assert.deepEqual([set.attempt.score, set.attempt.pass, set.written[0].status], [2, true, 'pending']);
  assert.match(set.written[0].reason, /No model chosen/);
  assert.ok((await store.progress('dyn')).practice['rates-2'].passed);
  // With AI back, the kept answer is read; a sure verdict is evidence, a disputed one stops counting.
  learning.available = async () => ({ ok: true, model: 'Fake tutor' });
  set = await learning.practice(where, 'rates-2', { type: 'assess' });
  assert.deepEqual([set.written[0].status, set.written[0].verdict, set.written[0].by.model], ['assessed', 'meets', 'Fake tutor']);
  let record = await store.learning('dyn');
  assert.equal(record.evidence.filter((x) => x.source === 'written' && x.correct === true).length > 0, true);
  await learning.dispute(where, set.written[0].id);
  record = await store.learning('dyn');
  assert.ok(record.evidence.filter((x) => x.source === 'written').every((x) => x.disputed));
  // A new set favours what is not yet shown.
  const next = await learning.practice(where, 'rates-2');
  assert.ok(next.questions.some((q) => !set.questions.some((p) => p.id === q.id)));
});

test('an unsure assessment is kept as feedback, not evidence either way', async t => {
  const { store, learning, where } = await setup(t, { script: { 'learning.assess': () => ({ verdict: 'partly', sure: false, feedback: 'Some of it.', missing: ['the flow'] }) } });
  const set = await learning.practice(where, 'rates-2');
  await learning.practice(where, 'rates-2', { type: 'submit', answers: { [set.prompt.id]: 'A stock is a thing.' } });
  const row = (await store.learning('dyn')).evidence.find((x) => x.source === 'written');
  assert.equal(row.correct, null);
});

test('the quick check, states, and a Fixed course refusing all of it', async t => {
  const { store, learning, where } = await setup(t);
  let view = await learning.view(where);
  assert.ok(view.quick.questions.length >= 2 && view.quick.state === null);
  assert.ok(view.quick.questions.every((q) => q.answer === undefined));
  view = await learning.quick(where, Object.fromEntries(view.quick.questions.map((q) => [q.id, ''])));
  assert.equal(view.quick.state, 'taken');
  await assert.rejects(() => learning.quick(where, null), /already done/);
  assert.ok(Object.values(view.states).some((s) => s.state === 'practicing'));
  const fixed = await store.add({ ...(await sample()), id: 'plain' });
  await assert.rejects(() => learning.view({ course: fixed.id }), /Fixed/);
  await assert.rejects(() => learning.lesson({ course: fixed.id }, 'ratio-balance'), /Fixed/);
});

test('the owner converts a course either way; export carries a Dynamic course whole', async t => {
  const { store, learning } = await setup(t);
  const exported = JSON.parse(await store.exported('dyn'));
  assert.equal(exported.mode, 'dynamic');
  assert.equal(exported.units[1].items[0].approach, 'dynamic');
  assert.equal(exported.units[1].items[0].checks[0].answer, 15);
  const fixed = await learning.convert('dyn', 'fixed');
  assert.equal(fixed.dropped, 1, 'the written prompt has no Fixed form');
  const now = await store.course('dyn');
  assert.equal(now.mode, 'fixed');
  assert.ok(now.units[1].items.every((i) => !i.approach) && now.units[1].items[0].steps.some((s) => s.type === 'check'));
  await learning.convert('dyn', 'dynamic');
  const taught = await learning.teachWithAI('dyn', 'ratio-scaling');
  assert.equal((await store.course('dyn')).units[0].items.find((i) => i.id === 'ratio-scaling').approach, 'dynamic');
  assert.equal(taught.mode, 'dynamic');
});
