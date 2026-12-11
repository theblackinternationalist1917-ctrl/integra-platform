'use strict';
/*
 * The writer's own second reading of a finished course, in one request to the same model
 * (`courses.review`), before the course is kept:
 *
 *   keys     every question keyed by hand (choice, numeric) is answered again without its key;
 *            where the two answers disagree, the question is left out
 *   figures  every figure is judged against the lesson around it: does its mechanism model the
 *            idea, or is it a borrowed picture (a balance for "two sides of a debate")? A figure
 *            that does not fit is taken out — a figure step goes, a question that needs the figure
 *            goes, a question that merely shows one keeps its words and loses the picture
 *
 * Figure keys need no second reading: they are computed from the figure itself. Each removal is
 * said in the course's notes, which its page shows.
 */
const LONG = { timeout: 10 * 60000 };
const { createHash } = require('node:crypto');

/** A figure's words: everything a reader of the drawing would see, for judging whether it fits. */
function shownWords(f) {
  const { data, ...description } = f;
  return JSON.stringify(description).slice(0, f.kind === 'animation' ? 26000 : 3200);
}

/** Every figure in a course, with where it sits and the lesson words around it. */
function figuresOf(course) {
  const out = [];
  course.units.forEach((unit, u) => unit.items.forEach((item, i) => {
    if (item.approach === 'dynamic' || item.kind === 'reading') return;
    if (item.kind === 'lesson') {
      item.steps.forEach((step, k) => {
        const before = item.steps.slice(0, k).reverse().find((s) => s.type === 'read')?.body || '';
        if (step.figure) out.push({ at: [u, i, k, null], figure: step.figure, context: `${item.title}. ${before.slice(0, 600)} Task: ${step.task}` });
        if (step.visual) out.push({ at: [u, i, k, null], figure: { ...step.visual, use: step.visual.purpose }, context: `${item.title}. ${before.slice(0, 600)} Purpose: ${step.visual.purpose}` });
        if (step.question?.figure) out.push({ at: [u, i, k, null], question: step.question, figure: step.question.figure, context: `${item.title}. ${step.question.prompt}` });
      });
    } else item.questions.forEach((q, k) => { if (q.figure) out.push({ at: [u, i, null, k], question: q, figure: q.figure, context: `${item.title}. ${q.prompt}` }); });
  }));
  return out.map((f, n) => ({ ...f, id: `f${n + 1}` }));
}

async function reviewCourse({ engine, course, progress, notes, batchSize = 120, reviewed = {}, saveReview = async () => {}, strict = false, guard = () => {}, contextFor = () => [] }) {
  const { checkCourse, questionsOf, itemQuestions, grade } = await import('../../renderer/js/courseFormat.js');
  const { hiddenReadouts, assessmentOf } = await import('../../renderer/js/courseAssessment.js');
  const visibleFigure = q => ({ ...q.figure, readouts: (q.figure.readouts || []).filter(r => !hiddenReadouts(q).includes(r.value)) });
  const keyed = [...questionsOf(course).values()].filter((q) => q.type === 'choice' || q.type === 'numeric');
  const figures = figuresOf(course);
  if (figures.some(f => f.figure.kind === 'animation')) batchSize = 1;
  if (!keyed.length && !figures.length) return course;
  progress(`Checking ${keyed.length} answer keys and ${figures.length} figures`);
  const reply = { answers: [], figures: [] };
  for (let n = 0; n < Math.max(keyed.length, figures.length); n += batchSize) {
    guard();
    const questions = keyed.slice(n, n + batchSize), figs = figures.slice(n, n + batchSize);
    const payload = {
      questions: questions.map((q) => ({ id: q.id, type: q.type, prompt: q.prompt, choices: q.choices, unit: q.unit,
        ...(q.figure ? { figure: shownWords(visibleFigure(q)), assessment: JSON.stringify(assessmentOf(q)) } : {}) })),
      figures: figs.map((f) => ({ id: f.id, kind: f.figure.kind, use: f.figure.use || '',
        shows: shownWords(f.question ? visibleFigure(f.question) : f.figure), lesson: f.context,
        ...(f.question ? { assessment: JSON.stringify(assessmentOf(f.question)) } : {}) })),
      ...(strict ? { compact: true, choice_text: true } : {}),
      sources: await contextFor(questions, figs),
    };
    guard();
    const key = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const batch = reviewed[key] || await engine.request('courses.review', payload, LONG);
    guard();
    if (strict) {
      const exact = (rows, wanted) => Array.isArray(rows) && rows.length === wanted.length && rows.every((r, i) => r?.id === wanted[i].id);
      if (!exact(batch.answers, questions) || !exact(batch.figures, figs)) throw new Error('The review did not account for every question and figure; resume to retry');
      if (batch.answers.some((a, i) => typeof a.sure !== 'boolean' || !Number.isFinite(a.answer)
        || (questions[i].type === 'choice' && (!Number.isInteger(a.answer) || a.answer < 0 || a.answer >= questions[i].choices.length)))
        || batch.figures.some(f => typeof f.fits !== 'boolean')) throw new Error('The review returned an invalid verdict; resume to retry');
    }
    if (!reviewed[key]) await saveReview(key, batch);
    reply.answers.push(...(batch.answers || [])); reply.figures.push(...(batch.figures || []));
  }
  const uncertain = reply.answers.filter(a => a.sure === false).length;
  if (uncertain) notes.push(`${uncertain} answer key(s) need human review: the second reading was uncertain.`);

  const doubted = new Set();
  for (const a of reply.answers || []) {
    const q = keyed.find((k) => k.id === a.id);
    if (!q || a.sure === false) continue;
    const agrees = strict ? grade(q, a.answer).correct : q.type === 'choice' ? Number(a.answer) === q.answer
      : Math.abs(Number(a.answer) - q.answer) <= Math.max(q.tolerance, Math.abs(q.answer) * 0.01) + 1e-9;
    if (!agrees) doubted.add(q.id);
  }
  const unfit = new Map((reply.figures || []).filter((v) => v.fits === false).map((v) => [v.id, v.why]));
  // Taken out: unfit figure steps; questions that need an unfit figure; the picture beside a question that only shows one.
  const steps = new Set(), stripped = new Set();
  for (const f of figures.filter((x) => unfit.has(x.id))) {
    if (!f.question) steps.add(f.at.join());
    else if (strict || f.question.type === 'read' || f.question.type === 'set') doubted.add(f.question.id);
    else stripped.add(f.question.id);
  }
  const units = course.units.map((unit, u) => ({ ...unit, items: unit.items.map((item, i) => {
    if (item.kind === 'reading') return item;
    const plain = (q) => (stripped.has(q.id) ? (({ figure, ...rest }) => rest)(q) : q);
    if (item.approach === 'dynamic') {
      if (item.kind === 'lesson') return { ...item, checks: item.checks.filter((q) => !doubted.has(q.id)) };
      const bank = item.bank.filter((q) => !doubted.has(q.id));
      return { ...item, bank, count: Math.min(item.count, bank.length) };
    }
    if (item.kind === 'lesson') {
      return { ...item, steps: item.steps
        .filter((s, k) => !steps.has([u, i, k, null].join()) && !(s.type === 'check' && doubted.has(s.question.id)))
        .map((s) => (s.type === 'check' ? { ...s, question: plain(s.question) } : s)) };
    }
    return { ...item, questions: item.questions.filter((q) => !doubted.has(q.id)).map(plain) };
  }).filter((it) => (it.kind === 'reading' || (it.approach === 'dynamic' ? (it.kind === 'lesson' ? it.checks.length : it.bank.length >= 2) : it.kind === 'lesson' ? it.steps.length : it.questions.length))) })).filter((u) => u.items.length);

  const keys = [...doubted].filter((id) => keyed.some((q) => q.id === id)).length;
  if (keys) notes.push(`${keys} question${keys === 1 ? ' was' : 's were'} left out: checked again without its key, the model gave a different answer.`);
  if (unfit.size) {
    const why = [...unfit.values()].filter(Boolean)[0];
    notes.push(`${unfit.size} figure${unfit.size === 1 ? ' was' : 's were'} taken out for not modelling the idea of their lesson${why ? ` (for example: ${String(why).slice(0, 200)})` : ''}.`);
  }
  if (strict) {
    // A disputed key must not silently remove a required activity or a whole planned unit.
    const remaining = new Map(units.flatMap(u => u.items.map(it => [it.id, it])));
    for (const unit of course.units) for (const item of unit.items) {
      const kept = remaining.get(item.id);
      const inItem = itemQuestions(item).filter(q => q.type !== 'open');
      const invalidVisuals = figures.filter(f => f.question && inItem.some(q => q.id === f.question.id) && unfit.has(f.id));
      const thin = kept && (kept.approach === 'dynamic' ? (kept.kind === 'practice' ? kept.bank.length < 3 : kept.ideas.some(i => !kept.checks.some(q => q.idea === i.id)))
        : kept.kind === 'practice' && kept.questions.length < 3);
      if (!kept || thin || invalidVisuals.length) {
        const error = new Error(`“${item.title}” needs correction after review. Resume to rewrite this activity.`);
        error.repair = { reply: JSON.stringify({ item }), faults: inItem.filter(q => doubted.has(q.id)).map(q => {
          const rejected = invalidVisuals.find(f => f.question.id === q.id);
          if (rejected) return `Problem visual rejected for “${q.prompt}”: ${unfit.get(rejected.id)}. Rewrite the question and figure together: retain necessary givens, conceal the result and worked solution, unless reading that information is the intended skill. Do not merely remove evidence needed to solve the question.`;
          const reread = reply.answers.find(a => a.id === q.id);
          const named = answer => q.type === 'choice' ? q.choices[answer] : answer;
          return `Review disagreed on: ${q.prompt}. Original answer text: ${JSON.stringify(named(q.answer))}; independent answer text: ${JSON.stringify(named(reread?.answer))}. Replace the disputed prompt with a clearer question grounded in the material. Neither answer is automatically authoritative.`;
        }).slice(0, 12) };
        error.disputed = inItem.filter(q => doubted.has(q.id)).map(q => q.id);
        error.disputedFigures = invalidVisuals.map(f => f.id);
        error.activityId = item.id; throw error;
      }
    }
  }
  return checkCourse({ ...course, units });
}

module.exports = { reviewCourse, figuresOf, shownWords };
