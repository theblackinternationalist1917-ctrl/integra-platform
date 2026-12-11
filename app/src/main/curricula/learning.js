'use strict';
/*
 * Dynamic study, for one learner, on their own device. Integra runs it; AI only words turns.
 *
 *   lessons AI teaches   learningSession.js decides each move from the lesson's stable parts;
 *                        `learning.turn` words teach / repair / answer / wrap, or the lesson's own
 *                        text does when no AI is available
 *   practice AI shapes   a set drawn from the bank for what this learner has not shown yet, plus
 *                        a written prompt; Integra marks the bank, `learning.assess` reads the
 *                        written answer, keeping how sure it is — or keeps it to assess later
 *   hints                `learning.hint` sees a check without its key; a hint that gives the answer
 *                        away anyway is refused. A hinted answer is assisted
 *   the quick check      one question per objective from the course's own sets, skippable, no AI
 *
 * Every answer is evidence in the learner's private record (courses.js); states are learningModel.js's.
 * Nothing here declares completion or reaches anyone else.
 */
const crypto = require('node:crypto');
const LONG = { timeout: 5 * 60000 };
const format = () => import('../../renderer/js/courseFormat.js');
const model = () => import('../../renderer/js/learningModel.js');
const sessions = () => import('../../renderer/js/learningSession.js');
const approach = () => import('../../renderer/js/courseApproach.js');
const newId = () => crypto.randomBytes(6).toString('hex');

class DynamicLearning {
  constructor({ engine, available, personal, shared }) {
    Object.assign(this, { engine, available, personal, shared });
    this.busy = new Set();
  }

  /** `{course}` is one of your own courses; `{workflow}` one shared with you. */
  async target(where) {
    if (where?.workflow) { const runtime = await this.shared.runtime(); return this.shared.local(runtime, String(where.workflow)); }
    return { store: this.personal, id: String(where?.course || '') };
  }
  async open(where) {
    const t = await this.target(where), course = await t.store.course(t.id);
    if (course.mode !== 'dynamic') throw new Error('This course is Fixed: it is studied as written, without AI');
    return { ...t, course };
  }
  async exclusive(key, work) {
    if (this.busy.has(key)) throw new Error('That is still being worked on');
    this.busy.add(key);
    try { return await work(); } finally { this.busy.delete(key); }
  }

  /** One tutor job, or why it cannot run; `by` names the model for the learner to see. */
  async ai(op, payload) {
    const status = await this.available().catch((e) => ({ ok: false, reason: e.message }));
    if (!status.ok) { const e = new Error(status.reason || 'No AI is available'); e.unavailable = true; throw e; }
    const caps = await this.engine.request('courses.capabilities', {}, LONG);
    if (!caps.learning) { const e = new Error('Dynamic study needs the current Integra engine'); e.unavailable = true; throw e; }
    return { ...(await this.engine.request(op, payload, LONG)), by: status.model };
  }

  // --- what the page shows ----------------------------------------------------------------------
  async view(where) {
    const { store, id, course } = await this.open(where);
    const [{ objectiveStates, objectivesOf, suggest, quickCheck }, { publicCourse, itemQuestions }] = await Promise.all([model(), format()]);
    const record = await store.learning(id), progress = await store.progress(id), pub = publicCourse(course);
    const questions = new Map(pub.units.flatMap((u) => u.items.flatMap(itemQuestions)).map((q) => [q.id, q]));
    const next = suggest(course, progress, record);
    const pending = Object.values(record.sets).flatMap((s) => s.written || []).filter((w) => w.status === 'pending').length;
    return {
      objectives: objectivesOf(course), states: objectiveStates(course, record),
      suggestion: next ? { unit: next.unit.id, item: next.item.id, why: next.why } : null,
      quick: { state: record.quick?.state || null, questions: record.quick ? [] : quickCheck(course).map((q) => questions.get(q)).filter(Boolean) },
      sessions: Object.fromEntries(Object.entries(record.sessions).map(([item, s]) => [item, { done: s.done, ideas: s.ideas.map((i) => i.state) }])),
      pending, ai: await this.available().catch(() => ({ ok: false })),
    };
  }

  // --- the quick check --------------------------------------------------------------------------
  async quick(where, answers) {
    const { store, id, course } = await this.open(where);
    const [{ quickCheck }, { questionsOf, grade }] = await Promise.all([model(), format()]);
    return store.serial(async () => {
      const record = await store.learning(id);
      if (record.quick) throw new Error('The quick check is already done');
      if (answers == null) { record.quick = { state: 'skipped', at: Date.now() }; await store.saveLearning(id, record); return this.view(where); }
      const all = questionsOf(course), rows = quickCheck(course).map((q) => ({ question: q, correct: grade(all.get(q), answers[q]).correct, source: 'quick' }));
      await store.evidence(id, course, rows);
      const after = await store.learning(id);
      after.quick = { state: 'taken', at: Date.now(), right: rows.filter((r) => r.correct).length, of: rows.length };
      await store.saveLearning(id, after);
      return this.view(where);
    });
  }

  // --- a lesson AI teaches ----------------------------------------------------------------------
  /** `input`: { type: 'open' | 'answer' | 'ask' | 'hint' | 'restart', response?, sure?, reasoning?, text? } */
  async lesson(where, itemId, input = { type: 'open' }) {
    const { store, id, course } = await this.open(where);
    const hit = course.units.flatMap((u) => u.items.map((item) => ({ unit: u, item }))).find((x) => x.item.id === itemId);
    if (!hit || hit.item.kind !== 'lesson' || hit.item.approach !== 'dynamic') throw new Error('That lesson is not one AI teaches');
    const lesson = hit.item;
    return this.exclusive(`${id}:${itemId}`, async () => {
      const S = await sessions(), { grade } = await format();
      let record = await store.learning(id);
      let session = input.type === 'restart' || !record.sessions[itemId] ? S.startSession(lesson) : record.sessions[itemId];
      const save = async () => store.serial(async () => { record = await store.learning(id); record.sessions[itemId] = session; await store.saveLearning(id, record); });
      // The check asked and not yet answered — a question or hint in between does not move past it.
      const waiting = () => (session.awaiting ? [...session.turns].reverse().find((t) => t.role === 'check' && t.question === session.awaiting) : null);
      const checkOf = (qid) => lesson.checks.find((q) => q.id === qid);
      const learnerRows = () => session.turns.filter((t) => t.role === 'learner' && t.kind === 'answer').slice(-4)
        .map((t) => ({ check: (({ prompt, choices, unit }) => ({ prompt, choices, unit }))(checkOf(t.question)), answer: t.shownResponse, correct: t.correct, sure: t.sure, shown: t.shown, reasoning: t.reasoning }));
      const word = async (move, extra = {}) => {
        const idea = lesson.ideas[Math.min(session.idea, lesson.ideas.length - 1)];
        try {
          const r = await this.ai('learning.turn', { move, lesson: { title: lesson.title, aim: lesson.aim, misconceptions: lesson.misconceptions, notes: lesson.notes },
            idea: { text: idea.text, example: idea.example }, ideas: lesson.ideas.map((i) => i.text), learner: learnerRows(), ...extra });
          return { text: r.text, by: r.by };
        } catch {
          const lastAnswered = [...session.turns].reverse().find((t) => t.kind === 'answer');
          return { text: S.fallback(lesson, session, move, lastAnswered && checkOf(lastAnswered.question)), by: null };
        }
      };

      if (input.type === 'answer') {
        const asked = waiting();
        if (!asked) throw new Error('There is no question waiting for an answer');
        const q = checkOf(asked.question), result = grade(q, input.response);
        const sure = input.sure !== false;
        const shownResponse = q.type === 'choice' ? q.choices[Number(input.response)] ?? '' : String(input.response ?? '').slice(0, 200);
        session.turns.push({ role: 'learner', kind: 'answer', question: q.id, response: input.response, shownResponse, correct: result.correct, sure,
          shown: result.shown, explanation: result.explanation, reasoning: String(input.reasoning || '').slice(0, 1000) });
        await store.serial(() => store.evidence(id, course, [{ question: q.id, correct: result.correct, sure, source: 'session', assisted: asked.assisted || undefined }]));
        S.answered(lesson, session, { correct: result.correct, sure });
      } else if (input.type === 'ask') {
        const text = String(input.text || '').trim().slice(0, 1000);
        if (!text) throw new Error('Write your question first');
        session.turns.push({ role: 'learner', kind: 'ask', text });
        const reply = await word('answer', { question: text });
        session.turns.push({ role: 'tutor', move: 'answer', ...reply });
      } else if (input.type === 'hint') {
        const asked = waiting();
        if (!asked) throw new Error('There is no question to hint at');
        const hint = await this.hint(lesson.aim, lesson.ideas[session.idea]?.text, checkOf(asked.question));
        asked.assisted = true;
        session.turns.push({ role: 'tutor', move: 'hint', ...hint });
      }
      // Run on until the learner is needed: worded turns are written, the next check is asked.
      for (let guard = 0; guard < 40 && !waiting(); guard++) {
        const mv = S.nextMove(lesson, session);
        if (mv.move === 'done') break;
        if (mv.move === 'predict' || mv.move === 'check') { S.asked(session, mv.question, S.assistedNow(session)); break; }
        const reply = await word(mv.move);
        session.turns.push({ role: 'tutor', move: mv.move, ...reply });
        S.afterTurn(lesson, session, mv.move);
        await save();
      }
      await save();
      if (session.done && !(await store.progress(id)).lessons[itemId]?.done) await store.step(id, itemId, 0, true).catch(() => {});
      return this.publicSession(lesson, session);
    });
  }

  async publicSession(lesson, session) {
    const { publicCourse } = await format();
    const checks = new Map(publicCourse({ units: [{ items: [lesson] }] }).units[0].items[0].checks.map((q) => [q.id, q]));
    return { done: session.done, idea: session.idea, of: lesson.ideas.length, ideas: session.ideas.map((i) => i.state), awaiting: Boolean(session.awaiting),
      turns: session.turns.map((t) => (t.role === 'check' ? { ...t, question: checks.get(t.question) } : t)) };
  }

  /** A hint that keeps the key hidden, or an error; a hint naming the answer is refused. */
  async hint(aim, idea, q) {
    const { shown } = await import('../../renderer/js/courseFormula.js');
    const key = q.type === 'choice' ? q.choices[q.answer] : shown(q.answer, 4);
    const leaks = (text) => (q.type === 'choice' ? key.length > 1 && text.toLowerCase().includes(key.toLowerCase())
      : new RegExp(`(^|[^\\d.])${key.replace('.', '\\.')}($|[^\\d])`).test(text));
    const { publicCourse } = await format();
    const visible = publicCourse({ units: [{ items: [{ kind: 'practice', questions: [q] }] }] }).units[0].items[0].questions[0];
    for (let n = 0; n < 2; n++) {
      const r = await this.ai('learning.hint', { aim, idea, question: visible });
      if (!leaks(r.text)) return { text: r.text, by: r.by };
    }
    throw new Error('No hint could be written without giving the answer away');
  }

  // --- practice AI shapes -----------------------------------------------------------------------
  /** `input`: { type: 'open' | 'submit' | 'assess' | 'hint', answers?, question? } */
  async practice(where, itemId, input = { type: 'open' }) {
    const { store, id, course } = await this.open(where);
    const hit = course.units.flatMap((u) => u.items.map((item) => ({ unit: u, item }))).find((x) => x.item.id === itemId);
    if (!hit || hit.item.kind !== 'practice' || hit.item.approach !== 'dynamic') throw new Error('That set is not one AI shapes');
    const set = hit.item;
    return this.exclusive(`${id}:${itemId}`, async () => {
      const [{ objectiveStates, questionMap }, { grade, publicCourse }] = await Promise.all([model(), format()]);
      let record = await store.learning(id);
      const keep = (current) => store.serial(async () => { record = await store.learning(id); record.sets[itemId] = current; await store.saveLearning(id, record); });
      let current = record.sets[itemId];
      if (input.type === 'hint') {
        const q = set.bank.find((x) => x.id === input.question);
        if (!q || !current?.questions.includes(q.id) || current.submitted) throw new Error('Choose a question in the open set');
        const hint = await this.hint(set.aim, '', q);
        current.hinted = [...new Set([...(current.hinted || []), q.id])];
        await keep(current);
        return { ...(await this.publicSet(set, current)), hint: { question: q.id, ...hint } };
      }
      if (input.type === 'open' && (!current || current.submitted)) {
        // What this learner has not shown yet comes first; questions they already got right go last.
        const states = objectiveStates(course, record), map = questionMap(course);
        const rank = (q) => {
          const right = record.evidence.some((e) => e.question === q.id && e.correct && !e.assisted);
          const worst = Math.min(...(map.get(q.id)?.objectives || []).map((o) => ({ revisit: 0, practicing: 1, unassessed: 2, demonstrated: 3 })[states[o]?.state] ?? 2), 2);
          return (right ? 10 : 0) + worst + Math.random() * 0.5;
        };
        const picked = [...set.bank].sort((a, b) => rank(a) - rank(b)).slice(0, set.count).map((q) => q.id);
        const answeredWritten = new Set(Object.values(record.sets).flatMap((s) => (s.written || []).map((w) => w.question)));
        const prompt = set.written.find((w) => !answeredWritten.has(w.id)) || set.written[0];
        current = { id: newId(), at: Date.now(), questions: picked, prompt: prompt?.id || null, written: [], submitted: false };
        await keep(current);
      }
      if (input.type === 'submit') {
        if (!current || current.submitted) throw new Error('Open the set first');
        const answers = input.answers && typeof input.answers === 'object' ? input.answers : {};
        const results = {};
        for (const qid of current.questions) results[qid] = grade(set.bank.find((q) => q.id === qid), answers[qid]);
        const score = Object.values(results).filter((r) => r.correct).length, total = current.questions.length;
        const attempt = { at: Date.now(), score, total, pass: (score / total) * 100 >= course.passMark };
        await store.serial(() => store.evidence(id, course, current.questions.map((qid) => ({ question: qid, correct: results[qid].correct, source: 'practice',
          assisted: current.hinted?.includes(qid) || undefined }))));
        const response = String(answers[current.prompt] ?? '').trim();
        current = { ...current, submitted: true, results, attempt,
          written: current.prompt && response ? [{ id: newId(), question: current.prompt, at: Date.now(), response: response.slice(0, 4000), status: 'pending' }] : [] };
        await keep(current);
        await store.practiced(id, itemId, attempt);
      }
      if (input.type === 'submit' || input.type === 'assess') current = await this.assessSet(store, id, course, set, current, keep);
      return this.publicSet(set, current, publicCourse);
    });
  }

  /** Written answers still waiting are read now, if AI can; otherwise they wait, kept. */
  async assessSet(store, id, course, set, current, keep) {
    for (const w of current.written || []) {
      if (w.status !== 'pending') continue;
      const q = set.written.find((x) => x.id === w.question);
      try {
        const r = await this.ai('learning.assess', { aim: set.aim, question: q, response: w.response });
        Object.assign(w, { status: 'assessed', verdict: r.verdict, sure: r.sure, feedback: r.feedback, missing: r.missing, by: { model: r.by, at: Date.now() } });
        // A sure verdict is evidence; an unsure one is kept as feedback only.
        const correct = r.sure ? r.verdict === 'meets' : null;
        await store.serial(() => store.evidence(id, course, [{ question: q.id, correct, sure: r.sure, source: 'written', extra: { written: w.id } }]));
      } catch (e) { w.reason = e.message; }
      await keep(current);
    }
    return current;
  }

  async publicSet(set, current, publicCourse) {
    publicCourse ||= (await format()).publicCourse;
    const pub = publicCourse({ units: [{ items: [set] }] }).units[0].items[0];
    const byId = new Map([...pub.bank, ...pub.written].map((q) => [q.id, q]));
    return { id: current.id, submitted: current.submitted, questions: current.questions.map((q) => byId.get(q)), prompt: current.prompt ? byId.get(current.prompt) : null,
      results: current.results || null, attempt: current.attempt || null, hinted: current.hinted || [],
      written: (current.written || []).map(({ response, ...w }) => ({ ...w, response })) };
  }

  /** "I disagree": a written assessment the learner disputes stops counting either way. */
  async dispute(where, writtenId) {
    const { store, id } = await this.open(where);
    return store.serial(async () => {
      const record = await store.learning(id);
      const w = Object.values(record.sets).flatMap((s) => s.written || []).find((x) => x.id === writtenId);
      if (!w || w.status !== 'assessed') throw new Error('Only an assessed written answer can be disputed');
      w.disputed = true;
      for (const e of record.evidence) if (e.written === writtenId) e.disputed = true;
      await store.saveLearning(id, record);
      return { disputed: true };
    });
  }

  // --- the owner's choices about their own course ----------------------------------------------
  async convert(courseId, to) {
    if (!['fixed', 'dynamic'].includes(to)) throw new Error('Choose Fixed or Dynamic');
    const course = await this.personal.course(String(courseId)), { convertCourse } = await approach();
    const out = convertCourse(course, to);
    return { ...(await this.personal.replace(course.id, out.course)), dropped: out.dropped };
  }
  async teachWithAI(courseId, itemId) {
    const course = await this.personal.course(String(courseId)), { toDynamic } = await approach();
    if (course.mode !== 'dynamic') throw new Error('Convert the course to Dynamic first');
    let dropped = 0;
    const units = course.units.map((u) => ({ ...u, items: u.items.map((i) => { if (i.id !== itemId) return i; const out = toDynamic(i); dropped = out.dropped; return out.item; }) }));
    return { ...(await this.personal.replace(course.id, { ...course, units })), dropped };
  }
}

module.exports = { DynamicLearning };
