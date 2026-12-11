/*
 * Dynamic learning's private model: what a learner has shown about each of a course's objectives,
 * worked out from their own evidence, the same way in the main process and on the page.
 *
 *   evidence  { id, at, objective, question, item, source: 'check' | 'practice' | 'quick' | 'session' | 'written',
 *               correct: true | false | null, assisted, disputed?, verdict?, sure?, by? }
 *
 * Four states, never a score or a rank:
 *
 *   Unassessed    no answer yet — reading alone never counts
 *   Practicing    answers given, not yet shown securely
 *   Demonstrated  right without help on at least two different questions, and right the last time
 *   Revisit       was right before, wrong without help since — or shown so long ago it is worth a look
 *
 * A hint, or a second try after a repair, makes an answer assisted; an answer the learner was not
 * sure of, or an unsure assessment of a written one, is uncertain; a disputed assessment is set
 * aside. None of them can demonstrate an objective. These states guide what
 * to study next. They never mark anything complete: that is still the learner's own declaration.
 */

import { itemQuestions } from './courseFormat.js';

export const STATES = { unassessed: 'Unassessed', practicing: 'Practicing', demonstrated: 'Demonstrated', revisit: 'Revisit' };
const STALE = 45 * 24 * 3600 * 1000;

/**
 * A course's objectives: those it lists, else one per lesson — what a Dynamic lesson's brief aims
 * at, or a Fixed lesson's title — each building on the lesson before.
 */
export function objectivesOf(course) {
  if (course.objectives?.length) return course.objectives;
  const lessons = course.units.flatMap((u) => u.items.filter((i) => i.kind === 'lesson'));
  return lessons.map((l, n) => ({ id: l.id, text: l.brief?.aim || l.title, prerequisites: n ? [lessons[n - 1].id] : [] }));
}

/** The objectives an item teaches or tests: its own, else (for practice) its unit's lessons'. */
export function itemObjectives(unit, item, course) {
  if (item.kind === 'reading') return [];
  const listed = Boolean(course?.objectives?.length);
  if (item.objectives?.length) return item.objectives;
  if (item.kind === 'lesson') return listed ? [] : [item.id];
  return [...new Set(unit.items.filter((i) => i.kind === 'lesson').flatMap((i) => (i.objectives?.length ? i.objectives : listed ? [] : [i.id])))];
}

/** Where every question sits and which objectives an answer to it is evidence for. */
export function questionMap(course) {
  const out = new Map();
  for (const unit of course.units) for (const item of unit.items) {
    for (const q of itemQuestions(item)) out.set(q.id, { unit, item, question: q, objectives: q.objective ? [q.objective] : itemObjectives(unit, item, course) });
  }
  return out;
}

/** Each objective's state from the evidence. */
export function objectiveStates(course, record, now = Date.now()) {
  const out = {};
  for (const o of objectivesOf(course)) {
    const mine = (record?.evidence || []).filter((e) => e.objective === o.id && !e.disputed && e.correct !== null);
    const own = mine.filter((e) => !e.assisted && e.sure !== false);
    const right = new Set(own.filter((e) => e.correct).map((e) => e.question));
    const last = own.at(-1);
    let state = 'unassessed';
    if (mine.length) state = 'practicing';
    if (right.size >= 2 && last?.correct) state = now - last.at > STALE ? 'revisit' : 'demonstrated';
    else if (right.size && last && !last.correct) state = 'revisit';
    out[o.id] = { state, answered: mine.length, right: right.size, last: last?.at || null };
  }
  return out;
}

/**
 * What to study next: an objective to revisit first, then the first lesson or set (in course
 * order) teaching something not yet demonstrated, then anything unfinished.
 */
export function suggest(course, progress, record, now = Date.now()) {
  const states = objectiveStates(course, record, now);
  const done = (item) => Boolean(progress.lessons[item.id]?.done || progress.practice[item.id]?.passed);
  const all = course.units.flatMap((unit) => unit.items.map((item) => ({ unit, item })));
  const teaches = ({ unit, item }) => itemObjectives(unit, item, course);
  const revisit = all.find((x) => x.item.kind === 'lesson' && teaches(x).some((o) => states[o]?.state === 'revisit'));
  if (revisit) return { ...revisit, why: 'revisit' };
  const open = all.find((x) => !done(x) && (x.item.kind === 'reading' || teaches(x).some((o) => states[o]?.state !== 'demonstrated')));
  if (open) return { ...open, why: 'next' };
  const left = all.find((x) => !done(x));
  return left ? { ...left, why: 'rest' } : null;
}

/** The quick check: one question per objective, from the course's own practice, at most six. */
export function quickCheck(course, max = 6) {
  const map = [...questionMap(course).values()].filter((x) => x.item.kind === 'practice' && ['choice', 'numeric'].includes(x.question.type));
  const out = [];
  for (const o of objectivesOf(course)) {
    const hit = map.find((x) => x.objectives.includes(o.id) && !out.includes(x.question.id));
    if (hit) out.push(hit.question.id);
    if (out.length >= max) break;
  }
  return out;
}
