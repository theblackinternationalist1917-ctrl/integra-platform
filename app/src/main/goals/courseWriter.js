'use strict';
/*
 * A course written by a large model, checked by Integra before anyone takes it.
 *
 *   1. outline   the units and their lessons, from the topics and the chosen material
 *   2. units     each written in full (two at a time), then checked here with the code that plays
 *                courses (courseFormat.checkCourse) and the figure checks (figureFaults): a unit
 *                with faults goes back to the model with them, up to three times, and is left out
 *                of the course — said so, never hidden — if it still fails
 *   3. quotes    a quote is kept only if the material contains it word for word
 *   4. review    the same model reads the course again (courseReview.js): hand-typed keys are
 *                answered afresh without the key, and every figure is judged against its lesson;
 *                a disputed key or a figure that does not model its idea is taken out
 *
 * Figure questions need no second opinion: their keys are computed from the figure itself. What
 * comes out is an ordinary course file, played with no AI from then on.
 */
const LONG = { timeout: 10 * 60000 };
const format = () => import('../../renderer/js/courseFormat.js');
const figures = async () => ({ ...(await import('../../renderer/js/courseFigureSpec.js')), ...(await import('../../renderer/js/courseFigureFaults.js')) });
const kinds = () => import('../../renderer/js/courseFigureKinds.js');
const { reviewCourse } = require('./courseReview');
const squash = (text) => String(text || '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").split(/\s+/).join(' ').trim();

/** The model's ids are dropped: Integra numbers lessons and questions itself, so none collide. */
function withoutIds(value) {
  if (Array.isArray(value)) return value.map(withoutIds);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  // A Dynamic lesson's ideas keep their ids: its checks name the idea each one checks.
  for (const [k, v] of Object.entries(value)) if (k !== 'id') out[k] = k === 'figure' || k === 'ideas' ? v : withoutIds(v);
  return out;
}

/** Quotes the material does not contain word for word are taken out; a quote step goes entirely. */
function keepTrueQuotes(unit, corpus) {
  let dropped = 0;
  const found = (q) => q && corpus.includes(squash(q));
  for (const item of unit.items || []) {
    if (Array.isArray(item?.steps)) {
      item.steps = item.steps.filter((s) => { const keep = s?.type !== 'quote' || found(s.text); if (!keep) dropped += 1; return keep; });
      for (const s of item.steps) if (s?.question?.quote && !found(s.question.quote)) { delete s.question.quote; dropped += 1; }
    }
    for (const q of item?.questions || []) if (q?.quote && !found(q.quote)) { delete q.quote; dropped += 1; }
  }
  return dropped;
}

/**
 * The format check stops at the first fault; a model asked to fix one fault at a time spends its
 * corrections finding the next. So each item, and each lesson step on its own, is checked again
 * here, and every fault found goes back together.
 */
function everyFault(checkCourse, unit, first) {
  const faults = new Set();
  const trial = (items) => { try { checkCourse({ title: 'Check', mode: 'dynamic', units: [{ title: 'Check', items }] }); return null; } catch (e) { return e.message; } };
  const items = Array.isArray(unit?.items) ? unit.items : [];
  items.forEach((item, i) => {
    if (item?.kind === 'lesson' && Array.isArray(item.steps) && item.steps.length) {
      const shell = trial([{ ...item, steps: [{ type: 'read', body: 'x' }] }]);
      if (shell) faults.add(shell.replace('items[0]', `items[${i}]`).replace(/^units\[0\]\./, ''));
      item.steps.forEach((step, k) => {
        const fault = trial([{ ...item, steps: [step] }]);
        if (fault) faults.add(fault.replace(/^units\[0\]\.items\[0\]\.steps\[0\]/, `items[${i}].steps[${k}]`).replace(/^units\[0\]\./, ''));
      });
    } else if (item?.kind === 'practice' && Array.isArray(item.questions) && item.questions.length) {
      item.questions.forEach((q, k) => {
        const fault = trial([{ ...item, questions: [q] }]);
        if (fault) faults.add(fault.replace(/^units\[0\]\.items\[0\]\.questions\[0\]/, `items[${i}].questions[${k}]`).replace(/^units\[0\]\./, ''));
      });
    } else {
      const fault = trial([item]);
      if (fault) faults.add(fault.replace(/^units\[0\]\.items\[0\]/, `items[${i}]`).replace(/^units\[0\]\./, ''));
    }
  });
  if (!faults.size) faults.add(first.message.replace(/^units\[0\]\./, ''));
  return [...faults].slice(0, 20);
}

/** Everything wrong with one unit, as sentences for the model; empty when it is ready to take. */
async function unitFaults(unit, index) {
  const { checkCourse, itemQuestions } = await format();
  const { figureSpec, figureFaults } = await figures();
  let course;
  // Checked in a Dynamic course, where both kinds of part are valid; the writer asks for a part AI teaches only for one.
  try { course = checkCourse({ title: 'Check', mode: 'dynamic', units: [{ ...unit, id: `u${index + 1}` }] }); }
  catch (e) { return everyFault(checkCourse, unit, e); }
  const faults = [];
  const look = (raw, where) => {
    if (!raw.use) faults.push(`${where}.use is missing: name which of the ${raw.kind}'s uses it shows, or leave the figure out if none is the idea`);
    try { faults.push(...figureFaults(figureSpec(raw), where)); } catch (e) { faults.push(e.message); }
  };
  course.units[0].items.forEach((item, i) => {
    if (item.approach === 'dynamic' || item.kind === 'reading') return;
    if (item.kind === 'lesson') item.steps.forEach((s, k) => {
      if (s.figure) look(s.figure, `items[${i}].steps[${k}].figure`);
      if (s.question?.figure) look(s.question.figure, `items[${i}].steps[${k}].question.figure`);
    });
    else item.questions.forEach((q, k) => { if (q.figure) look(q.figure, `items[${i}].questions[${k}].figure`); });
    if (item.kind === 'practice' && item.questions.length < 3) faults.push(`items[${i}] needs at least 3 questions`);
  });
  for (const [i, item] of course.units[0].items.entries()) {
    if (item.approach === 'dynamic') continue;
    for (const q of itemQuestions(item)) {
      if (q.type === 'read' && q.figure.inputs?.some((x) => x.name === q.ask)) faults.push(`items[${i}]: a read question asks for “${q.ask}”, which the learner can see on its slider; ask for a derived value`);
    }
  }
  return faults;
}

function courseWriter({ engine, store, material }) {
  /** Whether this computer's AI can write a course: a large model, not one running on it. */
  async function available() {
    const { settings = {} } = await engine.settings();
    if (settings.provider === 'local') return { ok: false, reason: 'Writing a course needs a large model, such as Claude. The model downloaded to this computer can take courses, but not write them.' };
    if (!settings.model) return { ok: false, reason: 'No AI provider is set up. Choose one in Settings → AI.' };
    return { ok: true, model: settings.model };
  }

  async function write(input, progress = () => {}) {
    const request = String(input?.request || '').trim();
    if (!request) throw new Error('Say what the course should cover');
    const status = await available();
    if (!status.ok) throw new Error(status.reason);
    const level = ['school', 'intro', 'advanced'].includes(input.level) ? input.level : 'intro';
    const sources = await material(input.sources);
    const corpus = squash(sources.map((s) => s.text).join('\n'));
    const { outline } = await engine.request('courses.outline', { request, sources, units: Number(input.units) || 4, level }, LONG);
    const plan = outline.units;
    const units = new Array(plan.length).fill(null);
    const notes = [];
    let done = 0;
    progress(`Writing ${plan.length} units — 0 of ${plan.length} done`);

    const writeUnit = async (i) => {
      const wanted = plan[i];
      const mine = wanted.sources.length ? sources.filter((s) => wanted.sources.includes(s.name)) : sources;
      const ask = { unit: wanted, sources: mine, level, catalog: (await kinds()).catalogText(),
        course: { title: outline.title, summary: outline.summary, before: plan.slice(0, i).map((u) => u.title) } };
      let reply = await engine.request('courses.unit', ask, LONG);
      for (let attempt = 0; ; attempt++) {
        const unit = withoutIds(reply.unit);
        const dropped = keepTrueQuotes(unit, corpus);
        const faults = await unitFaults(unit, i);
        if (!faults.length) {
          if (dropped) notes.push(`${dropped} quote${dropped === 1 ? '' : 's'} in “${unit.title}” left out: the material does not say ${dropped === 1 ? 'it' : 'them'} word for word.`);
          units[i] = { ...unit, id: `u${i + 1}` };
          return;
        }
        if (attempt === 3) { notes.push(`“${wanted.title}” was left out: it still had faults after three corrections (${faults[0]}).`); return; }
        progress(`Correcting “${wanted.title}” — ${faults.length} fault${faults.length === 1 ? '' : 's'}`);
        reply = await engine.request('courses.unit', { ...ask, repair: { reply: reply.reply, faults } }, LONG);
      }
    };
    const queue = plan.map((_, i) => i);
    const worker = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        try { await writeUnit(i); } catch (e) { notes.push(`“${plan[i].title}” was left out: ${e.message}`); }
        done += 1;
        progress(`Writing ${plan.length} units — ${done} of ${plan.length} done`);
      }
    };
    await Promise.all([worker(), worker()]);
    const kept = units.filter(Boolean);
    if (kept.length < Math.min(2, plan.length)) throw new Error(`The course could not be written: ${notes.join(' ') || 'no unit passed its checks'}`);

    const { checkCourse } = await format();
    let course = checkCourse({ title: outline.title, summary: outline.summary, subject: outline.subject, level: outline.level,
      author: `Written with ${status.model}`, passMark: input.passMark ?? 70, sources: sources.map((s) => ({ name: s.name })), units: kept });

    course = await reviewCourse({ engine, course, progress, notes });
    course.notes = notes;
    course.status = 'draft';
    progress('Saving the course');
    return store.add(course);
  }

  return { available, write };
}

module.exports = { courseWriter, unitFaults, keepTrueQuotes, withoutIds };
