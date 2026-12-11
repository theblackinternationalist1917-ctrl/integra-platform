'use strict';
/* Courses kept apart from progress: keys stay in this process, lessons open in order, practice is
   passed at the course's mark, and a newer copy of a course keeps the progress made on the old. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CourseStore } = require('../src/main/goals/courses.js');

const SAMPLE = path.join(__dirname, '..', 'src', 'main', 'goals', 'sampleCourse.json');
const fresh = async () => new CourseStore(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-courses-')));
const sample = async () => JSON.parse(await fs.readFile(SAMPLE, 'utf8'));

test('reading pages and editable unit glossaries round-trip without grades or changed activity IDs', async t => {
  const store = await fresh();
  t.after(() => fs.rm(path.dirname(store.dir), { recursive: true, force: true }));
  const raw = await sample(), unit = raw.units[0];
  raw.status = 'draft';
  raw.mode = 'dynamic';
  unit.items.unshift({ id: 'ratio-foundations', kind: 'reading', title: 'Ratios explained',
    sections: [{ title: 'Definition', body: String.raw`A ratio compares quantities. $$r=\frac{a}{b}$$` }] });
  unit.glossary = [{ term: 'Ratio', definition: 'Comparison by division.' }];
  const { id } = await store.add(raw);
  const full = await store.full(id);
  assert.equal(full.version, 4);
  const { itemQuestions, checkCourse } = await import('../src/renderer/js/courseFormat.js');
  assert.deepEqual(itemQuestions(full.units[0].items[0]), []);
  const { suggest, itemObjectives } = await import('../src/renderer/js/learningModel.js');
  const first = full.units[0].items[0], open = await store.open(id);
  assert.deepEqual(itemObjectives(full.units[0], first, full), []);
  assert.equal(suggest(full, open.progress, { evidence: [] }).item.id, first.id);
  await assert.rejects(store.reviseReference(id, { unitId: full.units[0].id, entries: [unit.glossary[0],
    { term: 'RATIO', definition: 'Duplicate' }] }), /repeats a term/);
  assert.deepEqual((await store.full(id)).units[0].glossary, unit.glossary);
  await store.step(id, first.id, 0, true);
  const change = { unitId: full.units[0].id, itemId: first.id, entries: [{ title: 'Meaning', body: 'A ratio compares two quantities.' }] };
  const revised = await store.reviseReference(id, change);
  assert.equal(revised.units[0].items[0].id, first.id);
  assert.equal((await store.open(id)).course.units[0].items[0].sections[0].title, 'Meaning');
  assert.deepEqual(await store.learning(id).then(rec => rec.evidence), []);
  assert.ok((await store.progress(id)).lessons[first.id].done);
  await store.approve(id);
  await assert.rejects(store.reviseReference(id, change), /Only draft/);
  const exported = checkCourse(JSON.parse(await store.exported(id)));
  assert.deepEqual(exported.units[0].glossary, unit.glossary);
  assert.equal(exported.units[0].items[0].id, first.id);
});

test('a course is added, listed and opened without its keys', async () => {
  const store = await fresh();
  const added = await store.add(await sample());
  assert.equal(added.id, 'sample-ratios-rates-growth');
  assert.equal(added.items, 8);
  assert.equal((await store.list()).length, 1);
  const { course, progress } = await store.open(added.id);
  assert.ok(!JSON.stringify(course).includes('"answer"'));
  assert.deepEqual(progress.lessons, {});
});

test('lessons open in order, and a check is marked here', async () => {
  const store = await fresh();
  const { id } = await store.add(await sample());
  await assert.rejects(store.step(id, 'ratio-scaling', 1), /Finish the lessons before/);
  const right = await store.check(id, 'half-weight', 1);
  assert.equal(right.correct, true);
  const wrong = await store.check(id, 'level-it', { w: 1, d: 1 });
  assert.equal(wrong.correct, false);
  assert.match(wrong.shown, /lean = 0/);
  await store.check(id, 'level-it', { w: 6, d: 2 });
  const progress = await store.progress(id);
  assert.deepEqual([progress.checks['level-it'].first, progress.checks['level-it'].correct, progress.checks['level-it'].tries], [false, true, 2]);
  await store.step(id, 'ratio-balance', 4, true);
  await store.step(id, 'ratio-scaling', 2, true);
  assert.equal((await store.list())[0].next.id, 'ratios-practice');
});

test('practice passes at the mark, keeps every attempt, and stays passed', async () => {
  const store = await fresh();
  const { id } = await store.add(await sample());
  await store.step(id, 'ratio-balance', 4, true);
  await store.step(id, 'ratio-scaling', 2, true);
  const failed = await store.submit(id, 'ratios-practice', { 'ratios-practice-q1': '12' });
  assert.equal(failed.attempt.pass, false);
  const all = { 'ratios-practice-q1': '12', 'ratios-practice-q2': { w: 4, d: 6 }, 'ratios-practice-q3': 1, 'ratios-practice-q4': '4', 'ratios-practice-q5': 2 };
  const passed = await store.submit(id, 'ratios-practice', all);
  assert.deepEqual([passed.attempt.score, passed.attempt.total, passed.attempt.pass], [5, 5, true]);
  await store.submit(id, 'ratios-practice', {});
  const progress = await store.progress(id);
  assert.equal(progress.practice['ratios-practice'].attempts.length, 3);
  assert.ok(progress.practice['ratios-practice'].passed);
  await store.step(id, 'stocks-flows', 0); // the next unit is open
});

test('a newer copy of a course keeps the progress, and a removed course is kept aside', async () => {
  const store = await fresh();
  const { id } = await store.add(await sample());
  await store.step(id, 'ratio-balance', 4, true);
  const newer = await sample();
  newer.title = 'Ratios, Rates and Growth (2nd edition)';
  const again = await store.add(newer);
  assert.equal(again.done, 1);
  assert.equal(again.title, newer.title);
  await store.remove(id);
  assert.equal((await store.list()).length, 0);
  assert.equal((await fs.readdir(path.join(store.dir, 'removed'))).length, 2);
  await assert.rejects(store.open('../../etc'), /does not exist/);
});

test('a draft is reviewed before it is shared: cuts are checked, approval opens export', async () => {
  const store = await fresh();
  const draft = { ...(await sample()), id: 'draft-course', status: 'draft' };
  await store.add(draft);
  await assert.rejects(store.exported('draft-course'), /approve this course before sharing/);
  const cut = await store.cut('draft-course', [{ item: 'ratio-balance', step: 0 }, { question: 'ratios-practice-q3' }, { item: 'ratio-scaling' }]);
  const unit = cut.units[0];
  assert.equal(unit.items[0].steps[0].type, 'figure', 'the first reading is gone');
  assert.deepEqual(unit.items.map((i) => i.id), ['ratio-balance', 'ratios-practice'], 'the whole lesson is gone');
  assert.equal(unit.items[1].questions.length, 4);
  await assert.rejects(store.cut('draft-course', cut.units.flatMap((u) => u.items.map((i) => ({ item: i.id })))), /empty/);
  assert.equal((await store.approve('draft-course')).status, 'ready');
  const shared = JSON.parse(await store.exported('draft-course'));
  assert.equal(shared.status, 'ready');
  assert.ok(!('lessons' in shared) && !('checks' in shared), 'the shared file holds no progress');
});
