'use strict';
// Dynamic courses with a real downloaded model: one AI-taught lesson designed, a whole lesson taught
// (a wrong answer, an unsure one, a hint, a question), and a written answer assessed — through the
// production engine and the production Dynamic service, with timings and every reply kept.
// node bench/dynamic_small_model.cjs --model-file /path/model.gguf [--out /path/evidence]
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const GUI = path.resolve(__dirname, '../../Integra GUI');
const { EngineClient } = require(path.join(GUI, 'src/main/engineClient'));
const { CourseStore } = require(path.join(GUI, 'src/main/goals/courses'));
const { DynamicLearning } = require(path.join(GUI, 'src/main/curricula/learning'));
const arg = name => process.argv[process.argv.indexOf(name) + 1];
(async () => {
  if (!process.argv.includes('--model-file')) throw new Error('Give --model-file');
  const modelFile = path.resolve(arg('--model-file'));
  const out = process.argv.includes('--out') ? path.resolve(arg('--out')) : path.join(__dirname, 'results/dynamic-small-model');
  await fs.mkdir(out, { recursive: true });
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-dynamic-model-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const started = Date.now(), calls = [];
  const client = new EngineClient([path.resolve(__dirname, '../.venv/bin/python'), path.resolve(__dirname, '../runtime.py')],
    { timeout: 600000, env: { INTEGRA_KEYCHAIN: path.join(base, 'unused.keychain-db') } });
  const report = { model: path.basename(modelFile), steps: [] };
  try {
    await client.hello();
    const settings = { provider: 'local', model: path.basename(modelFile), local_model_path: modelFile, verifier: 'rules' };
    const { session_id } = await client.request('session.open', { vault: root, settings, capabilities: ['vault.search', 'vault.read', 'vault.apply'] });
    const engine = { request: async (op, msg) => {
      const row = { op, at: Date.now() - started }; calls.push(row);
      try { const result = await client.request(op, { ...msg, session_id }, { timeout: 600000 }); row.ms = Date.now() - started - row.at; row.ok = true;
        await fs.appendFile(path.join(out, 'trace.jsonl'), JSON.stringify({ op, input: msg, result }) + '\n'); return result; }
      catch (e) { row.ms = Date.now() - started - row.at; row.ok = false; row.error = e.message; throw e; }
    } };
    const step = async (name, work) => { const t = Date.now(); try { const value = await work(); report.steps.push({ name, ok: true, ms: Date.now() - t }); return value; }
      catch (e) { report.steps.push({ name, ok: false, ms: Date.now() - t, error: e.message }); throw e; } };

    // 1. A small model designs one AI-taught lesson's stable parts, checked like any course content.
    const designed = await step('design a lesson AI teaches', () => engine.request('courses.dynamicLesson', { compact: true, level: 'school',
      course: { title: 'Everyday quantities' }, unit: { title: 'Stocks and flows' }, lesson: { title: 'Stocks and flows', aim: 'Track an amount as it flows in and out' } }));
    const store = new CourseStore(base);
    const sample = JSON.parse(await fs.readFile(path.join(GUI, 'src/main/goals/sampleCourse.json'), 'utf8'));
    sample.id = 'bench'; sample.mode = 'dynamic';
    sample.units[1].items = [{ ...designed.item, id: 'taught' }, sample.units[1].items[1]];
    await step('the designed lesson passes the course check', () => store.add(sample));
    const course = await store.course('bench'), lesson = course.units[1].items[0];
    report.design = { ideas: lesson.ideas.map(i => i.text), checks: lesson.checks.map(q => ({ prompt: q.prompt, idea: q.idea, type: q.type })), misconceptions: lesson.misconceptions };

    // 2. The production service teaches it; the model only words the turns.
    const learning = new DynamicLearning({ engine, available: async () => ({ ok: true, model: path.basename(modelFile) }), personal: store, shared: null });
    const where = { course: 'bench' };
    const key = q => (q.type === 'choice' ? q.answer : q.answer);
    const wrong = q => (q.type === 'choice' ? (q.answer + 1) % q.choices.length : q.answer + 7);
    let s = await step('open the lesson', () => learning.lesson(where, 'taught'));
    let n = 0;
    for (let guard = 0; guard < 20 && !s.done; guard++) {
      const pending = s.turns.filter(t => t.role === 'check').at(-1);
      const q = lesson.checks.find(c => c.id === pending.question.id);
      if (n === 0) s = await step('hint for the first check', () => learning.lesson(where, 'taught', { type: 'hint' }));
      if (n === 1) s = await step('a question of the learner’s own', () => learning.lesson(where, 'taught', { type: 'ask', text: 'Is my bank balance a stock or a flow?' }));
      const response = n === 0 ? wrong(q) : key(q);
      s = await step(`answer ${n + 1}${n === 0 ? ' (wrong)' : n === 1 ? ' (right but unsure)' : ''}`, () => learning.lesson(where, 'taught', { type: 'answer', response, sure: n !== 1, reasoning: n === 0 ? 'I think it stays the same' : '' }));
      n += 1;
    }
    report.session = s.turns.filter(t => t.role === 'tutor').map(t => ({ move: t.move, by: t.by, words: t.text.split(/\s+/).length, text: t.text }));
    report.sessionDone = s.done;
    report.fallbacks = report.session.filter(t => !t.by).length;

    // 3. A written answer assessed against a rubric, with how sure the model is.
    const assessed = await step('assess a written answer', () => engine.request('learning.assess', { aim: lesson.aim,
      question: { prompt: 'Explain the difference between a stock and a flow, with an example.', rubric: 'A stock is an amount at a moment; a flow is a rate that changes it; gives an example of each.', answer: 'A stock is how much there is, like water in a tank; a flow changes it, like water running in.' },
      response: 'A stock is how much of something there is right now, like money in my account. A flow is what changes it, like my wages coming in each month.' }));
    report.assessment = assessed;
    const weak = await step('assess a weak written answer', () => engine.request('learning.assess', { aim: lesson.aim,
      question: { prompt: 'Explain the difference between a stock and a flow, with an example.', rubric: 'A stock is an amount at a moment; a flow is a rate that changes it; gives an example of each.', answer: 'A stock is how much there is; a flow changes it.' },
      response: 'They are both about money.' }));
    report.weakAssessment = weak;
    report.record = (await store.learning('bench')).evidence.map(e => ({ source: e.source, correct: e.correct, sure: e.sure !== false, assisted: !!e.assisted }));
  } catch (e) { report.error = e.message; process.exitCode = 1; }
  finally {
    report.calls = calls; report.seconds = Math.round((Date.now() - started) / 1000);
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
    try { await client.close?.(); } catch { /* already gone */ } await fs.rm(base, { recursive: true, force: true });
    console.log(JSON.stringify({ ok: !report.error, error: report.error, seconds: report.seconds, steps: report.steps.map(s => `${s.ok ? 'ok' : 'FAIL'} ${s.name} ${Math.round(s.ms / 1000)}s`),
      sessionDone: report.sessionDone, fallbacks: report.fallbacks, verdicts: [report.assessment?.verdict, report.assessment?.sure, report.weakAssessment?.verdict, report.weakAssessment?.sure] }, null, 1));
    process.exit(process.exitCode || 0);
  }
})();
