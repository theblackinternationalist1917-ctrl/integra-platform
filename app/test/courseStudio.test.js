'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CourseStore } = require('../src/main/goals/courses');
const { CourseDrafts } = require('../src/main/goals/courseDrafts');
const { courseStudio } = require('../src/main/goals/courseStudio');
const { TaskIdentity } = require('../src/main/taskIdentity');
const { sourceContext } = require('../src/main/goals/courseContext');
const outline = () => ({ title: 'Addition', summary: 'Add pairs.', subject: 'Math', level: 'Intro', units: [1, 2].map(n => ({
  title: `Unit ${n}`, summary: 'Count pairs.', lessons: [{ title: `Lesson ${n}a`, aim: 'Add two pairs.' }, { title: `Lesson ${n}b`, aim: 'Explain a sum.' }], practice: `Practice ${n}`, sources: ['Notes'] })) });
const question = () => ({ type: 'numeric', prompt: 'Two plus two?', answer: 4, tolerance: 0, explanation: 'Two pairs contain four.' });
const lesson = title => ({ kind: 'lesson', title, minutes: 4, steps: [
  { type: 'read', body: 'Two and two make four.' }, { type: 'read', body: 'Count two pairs.' },
  { type: 'check', question: question() }, { type: 'read', body: 'Together there are four objects.' }] });
async function fixture(t, hook = () => {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-course-studio-')); t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const vault = { isOpen: true, root, generation: 0 }, calls = [];
  const engine = { generation: 0, identity: new TaskIdentity(path.join(base, 'tasks')), localModels: { pathOf: () => '/fixture/model.gguf' },
    settings: async () => ({ settings: { provider: 'local', model: 'small-fixture' } }),
    async request(op, msg) {
      calls.push({ op, msg });
      const result = await hook(op, msg, calls);
      if (result !== undefined) return result;
      if (op === 'courses.capabilities') return { staged: true, visualPlans: true, dynamic: true };
      if (op === 'courses.dynamicLesson') return { item: { kind: 'lesson', approach: 'dynamic', title: msg.lesson.title, aim: msg.lesson.aim, minutes: 8,
        ideas: [{ id: 'i1', text: 'Pairs add.', example: 'Two pairs make four.' }], checks: [{ ...question(), idea: 'i1' }, { ...question(), idea: 'i1' }], misconceptions: ['Counting one pair.'] }, reply: '{}' };
      if (op === 'courses.dynamicPractice') return { item: { kind: 'practice', approach: 'dynamic', title: msg.unit.practice, aim: msg.unit.summary,
        bank: [1, 2, 3, 4, 5, 6].map(question), written: [{ type: 'open', prompt: 'Explain why two pairs make four.', rubric: 'Counts both pairs.', answer: 'Each pair is two; two twos are four.' }], count: 4 }, reply: '{}' };
      if (op === 'courses.visualPlan') return { visuals: [{ kind: 'comparison', purpose: 'Compare two ways to count.' }] };
      if (op === 'courses.visual') return { visual: null };
      if (op === 'courses.outline') return { outline: outline() };
      if (op === 'courses.lesson') return { item: lesson(msg.lesson.title), reply: '{}' };
      if (op === 'courses.practice') return { item: { kind: 'practice', title: msg.unit.practice, questions: [1, 2, 3, 4].map(question) }, reply: '{}' };
      if (op === 'courses.review') return { answers: msg.questions.map(q => ({ id: q.id, answer: 4, sure: true })), figures: [] };
      throw new Error('Unexpected op ' + op);
    } };
  const store = new CourseStore(base), drafts = new CourseDrafts(base);
  let reads = 0;
  const material = async () => { reads++; return [{ name: 'Notes', text: 'Two and two make four. Snapshot only.', path: 'private.md', revision: 'v1' }]; };
  const make = () => courseStudio({ engine, store, material, vault, drafts });
  return { base, engine, vault, calls, store, drafts, make, get reads() { return reads; } };
}

test('expanded plans and vetted references resume independently and export in teaching order', async t => {
  let stopPlanning = true, stopReview = true, rejectSecond = true;
  const f = await fixture(t, (op, msg) => {
    if (op === 'courses.capabilities') return { staged: true, visualPlans: true, dynamic: true, readingPages: true };
    if (op === 'courses.outline') {
      const plan = outline();
      assert.equal(msg.expanded, true);
      return { outline: { ...plan, units: plan.units.map(({ title, summary, sources }) => ({ title, summary, sources })) } };
    }
    if (op === 'courses.unitOutline') {
      if (msg.index === 1 && stopPlanning) throw new Error('Lost connection while planning');
      assert.deepEqual(msg.layout, { lessons: 8, readings: 2, glossary: true });
      return { lessons: Array.from({ length: 8 }, (_, i) => ({ title: `Skill ${i + 1}`, aim: `Learn skill ${i + 1}` })),
        readings: [{ title: 'Foundations', aim: 'Explain addition', before: 0 }, { title: 'Further reading', aim: 'Explain regrouping', before: 4 }],
        practice: 'Apply the unit' };
    }
    if (op === 'courses.reading') {
      assert.equal(msg.compact, true);
      return { item: { kind: 'reading', sections: ['Definitions', 'Reasoning', 'Worked example'].map(title => ({
        title, body: msg.repair ? 'Corrected explanation grounded in the source.' : 'Two pairs contain four objects.',
      })) }, reply: '{}' };
    }
    if (op === 'courses.glossary') return { glossary: ['Term', 'Addend', 'Sum'].map(term => ({ term, definition: `Definition of ${term}.` })) };
    if (op === 'courses.reviewText') {
      if (msg.title === 'Foundations' && stopReview) throw new Error('Lost connection during the reading review');
      if (msg.title === 'Further reading' && rejectSecond) return { verdict: 'revise', issues: ['Clarify the assumptions.'] };
      if (msg.kind === 'glossary') return { verdict: 'uncertain', issues: ['Check whether each term is used.'] };
      return { verdict: 'pass', issues: [] };
    }
    if (op === 'courses.practice') assert.match(msg.memory, /Further reading|Skill 8/);
  });
  const studio = f.make(), input = { request: 'Teach addition', units: 2, lessonsPerUnit: 8, readingPages: 2, glossary: true, visuals: false };
  await assert.rejects(studio.prepare(input), /Lost connection while planning/);
  const [{ id }] = await studio.list();
  stopPlanning = false;
  const plan = await f.make().open(id);
  assert.equal(f.calls.filter(c => c.op === 'courses.outline').length, 1);
  assert.equal(f.calls.filter(c => c.op === 'courses.unitOutline' && c.msg.index === 0).length, 1);
  assert.equal(plan.outline.units[0].lessons.length, 8);
  const invalid = structuredClone(plan.outline);
  invalid.units[0].readings[0].before = 8;
  await assert.rejects(studio.approve(id, plan.revision, invalid), /before one of/);
  const fresh = await studio.open(id);
  await studio.approve(id, fresh.revision, fresh.outline);
  await assert.rejects(studio.resume(id), /Lost connection during the reading review/);
  stopReview = false;
  await assert.rejects(f.make().resume(id), /Further reading.*Clarify the assumptions/);
  assert.equal(f.calls.filter(c => c.op === 'courses.reading' && c.msg.page.title === 'Foundations').length, 1);
  rejectSecond = false;
  const result = await f.make().resume(id);
  const course = await f.store.full(result.id);
  assert.equal(course.version, 4);
  assert.equal(course.units[0].items[0].kind, 'reading');
  assert.equal(course.units[0].items[5].title, 'Further reading');
  assert.match(course.units[0].items[5].sections[0].body, /Corrected explanation/);
  assert.equal(course.units[0].items.at(-1).kind, 'practice');
  assert.equal(course.units[0].glossary.length, 3);
  assert.match(course.notes.join(' '), /Check whether each term is used/);
  assert.equal((await studio.list())[0].total, 24);
  await assert.rejects(f.store.exported(course.id), /approve/i);
  await f.store.approve(course.id);
  const portable = JSON.parse(await f.store.exported(course.id));
  assert.deepEqual(portable.units[0].glossary, course.units[0].glossary);
  assert.deepEqual(portable.units[0].items[0], course.units[0].items[0]);
});
async function approved(f) {
  const s = f.make(), r = await s.prepare({ request: 'Teach addition', units: 2 });
  return { s, r: await s.approve(r.id, r.revision, r.outline) };
}
test('outline review is revision checked and no lesson is written before approval', async t => {
  const f = await fixture(t), s = f.make();
  let r = await s.prepare({ request: 'Teach addition' });
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson').length, 0);
  await assert.rejects(s.resume(r.id), /approve the outline first/);
  r = await s.open(r.id); // an error was journaled without losing the outline
  const changed = structuredClone(r.outline); changed.units.reverse(); changed.units[0].title = 'Edited unit';
  const saved = await s.approve(r.id, r.revision, changed, false);
  assert.equal(saved.approved, false);
  await assert.rejects(s.approve(r.id, r.revision, changed), /changed/);
  const fresh = await s.open(r.id);
  assert.equal(fresh.outline.units[0].title, 'Edited unit');
  await assert.rejects(s.approve(r.id, fresh.revision, { ...changed, units: [] }), /2–9/);
});
test('a new orchestrator resumes the source snapshot and skips accepted activities', async t => {
  let fail = true;
  const f = await fixture(t, (op, msg) => { if (op === 'courses.lesson' && msg.lesson.title === 'Lesson 1b' && fail) throw new Error('connection lost'); });
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /connection lost/);
  assert.equal((await s.list())[0].completed, 1);
  fail = false;
  const saved = await f.make().resume(r.id);
  assert.equal(f.reads, 1, 'resume does not reread changed vault material');
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson' && c.msg.lesson.title === 'Lesson 1a').length, 1);
  assert.equal(f.calls.filter(c => c.op === 'courses.unit').length, 0);
  const practice = f.calls.find(c => c.op === 'courses.practice');
  assert.match(practice.msg.memory, /Lesson 1a[\s\S]*Lesson 1b/);
  assert.ok(f.calls.filter(c => c.op === 'courses.review').every(c => c.msg.questions.length <= 6));
  const count = f.calls.length;
  assert.equal((await f.make().resume(r.id)).id, saved.id);
  assert.equal(f.calls.length, count, 'installed output is recovered with no inference');
});
test('a failed review resumes only unconfirmed batches', async t => {
  let review = 0, fail = true;
  const f = await fixture(t, op => { if (op === 'courses.review' && ++review === 2 && fail) throw new Error('review interrupted'); });
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /review interrupted/);
  const before = f.calls.filter(c => c.op === 'courses.lesson' || c.op === 'courses.practice').length;
  fail = false; await f.make().resume(r.id);
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson' || c.op === 'courses.practice').length, before);
  const firstId = f.calls.find(c => c.op === 'courses.review').msg.questions[0].id;
  assert.equal(f.calls.filter(c => c.op === 'courses.review' && c.msg.questions.some(q => q.id === firstId)).length, 1, 'first batch is not requested again');
});
test('export imports and plays with no AI, credentials, source files or private draft memory', async t => {
  const f = await fixture(t), { s, r } = await approved(f), saved = await s.resume(r.id);
  await assert.rejects(f.store.exported(saved.id), /approve/);
  await f.store.approve(saved.id);
  const raw = await f.store.exported(saved.id);
  assert.ok(!/private\.md|Snapshot only|"jobs"|"reviews"|"scope"|"memory"/.test(raw));
  f.engine.request = async () => { throw new Error('AI is off'); };
  const recipient = new CourseStore(path.join(f.base, 'recipient'));
  await recipient.add(JSON.parse(raw));
  const { course, progress } = await recipient.open(saved.id);
  assert.deepEqual(progress.checks, {});
  assert.equal(course.units.length, 2);
  const first = course.units[0].items[0], second = course.units[0].items[1], practice = course.units[0].items[2];
  const full = await recipient.full(saved.id);
  assert.equal((await recipient.check(saved.id, full.units[0].items[0].steps[2].question.id, '4')).correct, true);
  await recipient.step(saved.id, first.id, 3, true); await recipient.step(saved.id, second.id, 3, true);
  const answers = Object.fromEntries(full.units[0].items[2].questions.map(q => [q.id, '4']));
  assert.equal((await recipient.submit(saved.id, practice.id, answers)).attempt.pass, true);
  assert.equal((await f.store.progress(saved.id)).lessons[first.id], undefined, 'recipient progress is independent');
});
test('vault switches fence late replies and isolate saved drafts', async t => {
  let f;
  f = await fixture(t, op => { if (op === 'courses.lesson') f.vault.generation++; });
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /Vault changed/);
  assert.equal((await s.list())[0].completed, 0, 'late output is not accepted');
  const other = path.join(f.base, 'other'); await fs.mkdir(other); f.vault.root = other; f.vault.generation++;
  assert.deepEqual(await s.list(), []);
  await assert.rejects(s.open(r.id), /another vault/);
});
test('generation excludes concurrent resumes and reports failure without skipping a unit', async t => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, async op => { if (op === 'courses.lesson') { entered(); await held; throw new Error('failed item'); } });
  const { s, r } = await approved(f), running = s.resume(r.id);
  await started;
  await assert.rejects(s.resume(r.id), /already running/);
  await assert.rejects(s.remove(r.id), /Wait for/);
  release(); await assert.rejects(running, /failed item/);
  assert.equal((await f.store.list()).length, 0, 'no partial course is installed');
});
test('source retrieval finds relevant passages near the end within a fixed input budget', () => {
  const sources = [{ name: 'Long notes', text: 'Unrelated boilerplate.\n\n'.repeat(3000) + 'Primitive accumulation separates producers from means of production.' }];
  const selected = sourceContext(sources, 'primitive accumulation', 2000);
  assert.match(selected.map(s => s.text).join(''), /separates producers/);
  assert.ok(selected.reduce((n, s) => n + s.text.length, 0) <= 2000);
  assert.equal(selected[0].fingerprint.length, 64);
});
test('duplicate choices are collapsed without changing the keyed answer text', () => {
  const { distinctChoices } = require('../src/main/goals/courseStudio');
  const item = { kind: 'practice', questions: [{ type: 'choice', choices: ['4', '3', '4'], answer: 2 }] };
  assert.equal(distinctChoices(item), 1);
  assert.deepEqual(item.questions[0], { type: 'choice', choices: ['4', '3'], answer: 0 });
});
test('an interrupted visual job keeps its lesson and is retried independently', async t => {
  let broken = true;
  const f = await fixture(t, op => { if (op === 'courses.visual' && broken) throw new Error('visual interrupted'); });
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /visual interrupted/);
  const lessonCalls = f.calls.filter(c => c.op === 'courses.lesson').length;
  assert.equal(lessonCalls, 1);
  broken = false; await f.make().resume(r.id);
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson' && c.msg.lesson.title === 'Lesson 1a').length, 1);
});
test('a mixed-subject lesson composes independent visuals and resumes only the unfinished medium', async t => {
  const f = await fixture(t), original = f.engine.request.bind(f.engine); let interrupted = true;
  f.engine.request = async (op, msg, ...rest) => {
    const result = await original(op, msg, ...rest);
    if (op === 'courses.visualPlan') return { visuals: [{ kind: 'molecule', purpose: 'Inspect ethanol bonds.' }, { kind: 'function', purpose: 'Inspect a rate curve.' }] };
    if (op === 'courses.visual') {
      if (msg.kind === 'function' && interrupted) throw new Error('second medium interrupted');
      return { visual: { kind: msg.kind, title: 'Mixed example', alt: 'Relationships in the source material.', purpose: msg.purpose, caption: '',
        ...(msg.kind === 'molecule' ? { smiles: 'CCO' } : { expression: 'x^2', domain: [0, 3] }) } };
    }
    if (op === 'courses.review') result.figures = msg.figures.map(v => ({ id: v.id, fits: true, why: 'Matches source' }));
    return result;
  };
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /second medium/);
  const before = f.calls.filter(c => c.op === 'courses.visual' && c.msg.kind === 'molecule').length;
  interrupted = false; const result = await f.make().resume(r.id), course = await f.store.full(result.id);
  assert.equal(f.calls.filter(c => c.op === 'courses.visual' && c.msg.kind === 'molecule').length, before + 3, 'three later lessons use chemistry; the accepted first molecule is retained');
  assert.deepEqual(course.units[0].items[0].steps.filter(s => s.type === 'visual').map(s => s.visual.library), ['smiles-drawer', 'jsxgraph']);
  assert.equal(f.calls.filter(c => c.op === 'courses.visualPlan').length, 4, 'one plan per lesson, no replanning on resume');
  assert.ok(f.calls.filter(c => c.op === 'courses.visual' && c.msg.kind === 'molecule').every(c => !c.msg.catalog.includes('domain (')));
  assert.ok(f.calls.some(c => c.op === 'courses.review' && c.msg.figures.some(v => v.shows.includes('CCO'))), 'review sees the structure itself');
  await f.store.approve(result.id); const portable = JSON.parse(await f.store.exported(result.id));
  assert.ok(!JSON.stringify(portable).includes('visualPlan'));
  const recipient = new CourseStore(path.join(f.base, 'mixed-recipient')); await recipient.add(portable);
  assert.equal((await recipient.full(result.id)).units[0].items[0].steps.filter(s => s.type === 'visual').length, 2);
});
test('original animation is opt-in, independently saved and portable without a model', async t => {
  const f=await fixture(t),original=f.engine.request.bind(f.engine);
  f.engine.request=async(op,msg,...rest)=>{
    const reply=await original(op,msg,...rest);
    if(op==='courses.visualPlan')return {visuals:[{kind:'animation',purpose:'Show equal distances in equal times.'}]};
    if(op==='courses.visual')return {visual:{kind:'animation',title:'Motion',alt:'A dot travels steadily.',purpose:'A different goal invented by the designer.',
      caption:msg.repair?'The dot covers equal distances in equal times; scrub to compare positions. Illustrative distance scale.':'',
      width:600,height:260,duration:6,loop:true,elements:[{id:'dot',type:'circle',cx:80,cy:130,r:16,fill:'accent'}],
      tracks:[{target:'dot',property:'cx',expression:'80+440*p'}]}};
    if(op==='courses.review')reply.figures=msg.figures.map(v=>({id:v.id,fits:true,why:'Correct motion'}));
    return reply;
  };
  const {s,r}=await approved(f);
  await assert.rejects(s.resume(r.id),/Visual plan is invalid/);
  assert.equal(f.calls.filter(c=>c.op==='courses.visual').length,0);
  const next=await s.prepare({request:'Teach motion',animations:true});await s.approve(next.id,next.revision,next.outline);
  const result=await s.resume(next.id);
  assert.ok(f.calls.filter(c=>c.op==='courses.visual').every(c=>c.msg.animations===true&&c.msg.kind==='animation'));
  assert.ok(f.calls.some(c=>c.op==='courses.visual'&&c.msg.repair?.fault.includes('what the learner should notice')),'missing explanation is repaired');
  const reviews=f.calls.filter(c=>c.op==='courses.review').flatMap(c=>c.msg.figures);
  assert.ok(reviews.every(f=>JSON.parse(f.shows).purpose==='Show equal distances in equal times.'),'review judges the planned learning goal');
  await f.store.approve(result.id);const exported=JSON.parse(await f.store.exported(result.id));
  f.engine.request=async()=>{throw new Error('No AI available')};
  const recipient=new CourseStore(path.join(f.base,'animation-recipient'));await recipient.add(exported);
  const course=await recipient.full(result.id),scene=course.units[0].items[0].steps.find(s=>s.type==='visual').visual;
  assert.equal(scene.purpose,'Show equal distances in equal times.');
  const {animationSampler}=await import('../src/renderer/js/courseAnimationSpec.js');
  assert.equal(animationSampler(scene)(3).get('dot').cx,300);
});
test('a lost installation receipt recovers the same course with no further model calls', async t => {
  const f = await fixture(t), { s, r } = await approved(f);
  const update = f.drafts.update.bind(f.drafts); let fail = true;
  f.drafts.update = (...args) => update(args[0], args[1], args[2], async record => {
    await args[3](record);
    if (record.courseId && fail) { fail = false; throw new Error('receipt disk write failed'); }
  }, args[4]);
  await assert.rejects(s.resume(r.id), /receipt disk write failed/);
  const calls = f.calls.length, saved = await f.make().resume(r.id);
  assert.equal((await f.store.list()).length, 1);
  assert.equal(saved.id, (await f.store.list())[0].id);
  assert.equal(f.calls.length, calls);
});
test('embedded source images transfer without authoring state and are not repeated in every lesson', async t => {
  const f = await fixture(t), original = f.engine.request.bind(f.engine);
  f.engine.request = async (op, msg, ...rest) => {
    const reply = await original(op, msg, ...rest);
    if (op === 'courses.visualPlan') return { visuals: [{ kind: 'image', purpose: 'Inspect the supplied illustration.' }] };
    if (op === 'courses.visual' && msg.images.length) return { visual: { kind: 'image', asset: msg.images[0].id,
      title: 'Source illustration', alt: 'A fixture image.', purpose: 'Inspect the supplied illustration.', caption: '' } };
    if (op === 'courses.review') reply.figures = msg.figures.map(v => ({ id: v.id, fits: true, why: 'Relevant source illustration' }));
    return reply;
  };
  const s = f.make(), r = await s.prepare({ request: 'Teach addition', images: [{ title: 'Fixture', alt: 'A source illustration.', caption: '', attribution: 'Fixture author',
    data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' }] });
  await s.approve(r.id, r.revision, r.outline);
  const saved = await s.resume(r.id); await f.store.approve(saved.id);
  const exported = await f.store.exported(saved.id), course = JSON.parse(exported);
  assert.equal(course.version, 2);
  assert.equal((exported.match(/data:image\/png;base64/g) || []).length, 1);
  assert.ok(exported.includes('Fixture author'));
  assert.ok(!exported.includes('"jobs"') && !exported.includes('"scope"'));
  const recipient = new CourseStore(path.join(f.base, 'images-recipient'));
  await recipient.add(course); assert.equal((await recipient.open(saved.id)).course.version, 2);
});
test('review disputes retain repair evidence, evict disputed verdicts and preserve other work', async t => {
  const f = await fixture(t), original = f.engine.request.bind(f.engine); let disagree = true;
  f.engine.request = async (op, msg, ...rest) => {
    const result = await original(op, msg, ...rest);
    if (op === 'courses.review' && disagree) for (const answer of result.answers) if (answer.id.startsWith('u1-p1')) answer.answer = 99;
    if (op === 'courses.practice' && msg.repair) for (const q of result.item.questions) q.prompt = 'Revised: ' + q.prompt;
    return result;
  };
  const { s, r } = await approved(f);
  await assert.rejects(s.resume(r.id), /Resume to rewrite/);
  const lessonCalls = f.calls.filter(c => c.op === 'courses.lesson').length;
  disagree = false; await s.resume(r.id);
  const repair = f.calls.find(c => c.op === 'courses.practice' && c.msg.repair);
  assert.match(repair.msg.repair.faults.join(' '), /Original answer text.*independent answer text/);
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson').length, lessonCalls);
  assert.equal(f.calls.filter(c => c.op === 'courses.practice' && c.msg.unit.title === 'Unit 2').length, 1);
});
test('a problem visual that gives away the result repairs its activity instead of losing needed evidence', async t => {
  const f=await fixture(t),original=f.engine.request.bind(f.engine);
  f.engine.settings=async()=>({settings:{provider:'openai-compatible',model:'capable-fixture'}});
  f.engine.request=async(op,msg,...rest)=>{
    const reply=await original(op,msg,...rest);
    if(op==='courses.practice'&&msg.unit.title==='Unit 1')reply.item.questions[0].figure={kind:'balance',use:'equation',left:2,right:2,
      title:'Known quantities',caption:msg.repair?'Use the two given masses.':'The result is 4.',
      derived:[{name:'total',formula:'2+2'}],readouts:[{label:'Computed total',value:'total'}]};
    if(op==='courses.review')reply.figures=msg.figures.map(v=>({id:v.id,fits:!v.shows.includes('The result is 4.'),why:'The caption gives the result away.'}));
    return reply;
  };
  const s=f.make(),r=await s.prepare({request:'Teach addition',figures:true,visuals:false});await s.approve(r.id,r.revision,r.outline);
  await assert.rejects(s.resume(r.id),/Resume to rewrite/);
  const badReview=f.calls.find(c=>c.op==='courses.review'&&c.msg.figures.length);
  assert.deepEqual(JSON.parse(badReview.msg.figures[0].assessment).hiddenReadouts,['total']);
  assert.deepEqual(JSON.parse(badReview.msg.figures[0].shows).readouts,[]);
  const result=await s.resume(r.id);
  const repaired=f.calls.find(c=>c.op==='courses.practice'&&c.msg.repair);
  assert.match(repaired.msg.repair.faults.join(' '),/caption gives the result away/);
  assert.equal(f.calls.filter(c=>c.op==='courses.practice'&&c.msg.unit.title==='Unit 2').length,1);
  const final=await f.store.full(result.id);
  assert.ok(final.units[0].items.find(i=>i.kind==='practice').questions[0].figure,'the repaired evidence remains');
});

test('a Dynamic course is built for its purpose: written parts and parts AI teaches, chosen per lesson, checked and exported whole', async t => {
  const f = await fixture(t), s = f.make();
  let r = await s.prepare({ request: 'Teach addition', units: 2, mode: 'dynamic' });
  assert.equal(r.mode, 'dynamic');
  assert.ok(r.outline.units.every(u => u.lessons.every(l => l.approach === 'dynamic') && u.practiceApproach === 'dynamic'), 'parts AI teaches by default');
  const edited = structuredClone(r.outline); edited.units[0].lessons[0].approach = 'fixed';
  r = await s.approve(r.id, r.revision, edited);
  const course = await s.resume(r.id);
  const full = await f.store.course(course.id);
  assert.equal(full.mode, 'dynamic');
  const [written, taught, set] = full.units[0].items;
  assert.ok(!written.approach && written.steps.length, 'the chosen lesson is written in full');
  assert.deepEqual([taught.approach, taught.ideas.length, taught.checks[0].idea, set.approach, set.bank.length, set.written.length], ['dynamic', 1, 'i1', 'dynamic', 6, 1]);
  assert.equal(f.calls.filter(c => c.op === 'courses.lesson').length, 1, 'only the written lesson is written out');
  assert.equal(f.calls.filter(c => c.op === 'courses.visualPlan').length, 1, 'visuals are planned for written lessons only');
  const reviewed = new Set(f.calls.filter(c => c.op === 'courses.review').flatMap(c => c.msg.questions.map(q => q.id)));
  assert.ok(taught.checks.every(q => reviewed.has(q.id)) && set.bank.every(q => reviewed.has(q.id)), 'every key AI wrote is re-solved blind');
  const file = JSON.parse(await f.store.exported(course.id).catch(async () => { await f.store.approve(course.id); return f.store.exported(course.id); }));
  assert.equal(file.mode, 'dynamic');
  assert.equal(file.units[0].items[1].misconceptions[0], 'Counting one pair.');
});
test('a Fixed draft never asks for parts AI teaches', async t => {
  const f = await fixture(t), s = f.make();
  let r = await s.prepare({ request: 'Teach addition', units: 2 });
  const edited = structuredClone(r.outline); edited.units[0].lessons[0].approach = 'dynamic';
  r = await s.approve(r.id, r.revision, edited);
  assert.equal(r.outline.units[0].lessons[0].approach, 'fixed');
  const course = await f.store.course((await s.resume(r.id)).id);
  assert.equal(course.mode, 'fixed');
  assert.equal(f.calls.filter(c => c.op.startsWith('courses.dynamic')).length, 0);
});
