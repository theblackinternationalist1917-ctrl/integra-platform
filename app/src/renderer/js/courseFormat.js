/*
 * A course: the same DNA as a plan (ordered stages, practice passed at a mark, material it is
 * grounded in) laid out as units of lessons and practice, and fixed once written. A course is
 * reusable: the file holds only the course, never anyone's progress, so a teacher can hand the same
 * file to a whole class and each learner's progress is kept beside it (main/goals/courses.js).
 *
 *   course   { format, version, id, title, summary, subject, level, author, passMark, sources, units,
 *              mode: 'fixed' | 'dynamic', objectives: [{ id, text, prerequisites }] }
 *   unit     { id, title, summary, items: [lesson | practice] }
 *   lesson   { id, kind: 'lesson', title, minutes, steps, objectives?, aim?, misconceptions? }
 *   step     read { body } | figure { figure, body, task } | check { question } | quote { text, source }
 *   practice { id, kind: 'practice', title, questions, objectives? }
 *   dynamic  (Dynamic courses only) a lesson or practice set AI teaches (learningSession.js), from parts as
 *            stable as a Fixed one's — authored, reviewed, exported and marked by Integra:
 *              lesson   { approach: 'dynamic', aim, ideas: [{ id, text, example, media }], checks: [question],
 *                         misconceptions: [str], notes }
 *              practice { approach: 'dynamic', aim, bank: [question], written: [open question], count }
 *            AI only words the explanations, repairs and feedback, one short turn at a time; what it
 *            writes for one learner stays in that learner's private record
 *   question choice { choices, answer } | numeric { answer, tolerance, unit } (each may name an idea)
 *            open { rubric, answer } — a written answer AI assesses; only a Dynamic set's `written`
 *            read { figure, at, ask, tolerance }  — read a value off a figure set to `at`
 *            set  { figure, target: { value, equals, tolerance } } — move the sliders until it holds
 *
 * Everything runs without AI once written: questions are graded here by comparison, and a figure
 * question's key is computed from the figure's own formulas, never typed by whoever wrote it.
 * `checkCourse` is the gate every course passes — opened, imported or written by a model.
 *
 * A course is Fixed or Dynamic, chosen when it is made, and one is never turned into the other.
 * A Fixed course needs no AI at all, now or ever. A Dynamic course mixes written lessons and sets
 * with parts AI teaches from stable, authored components, and keeps a private learning record.
 * Version 3 marks a Dynamic course or one with explicit objectives, which needs this Integra.
 */

import { figureSpec, figureJson, str, num, list } from './courseFigureSpec.js';
import { evaluate, shown } from './courseFormula.js';
import { visualSpec } from './courseVisualSpec.js';

export const FORMAT = 'integra-course';
export const VERSION = 4;
export const COURSE_LIMITS = Object.freeze({ units: 20, itemsPerUnit: 20, items: 340, lessonsPerUnit: 12, readingsPerUnit: 4 });
export const itemLabel = kind => ({ reading: 'Reading page', lesson: 'Lesson', practice: 'Practice' })[kind];
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/i;

function idOf(value, fallback, seen, where) {
  const id = typeof value === 'string' && ID.test(value) ? value : fallback;
  if (seen.has(id)) throw new Error(`${where}.id “${id}” is used twice`);
  seen.add(id);
  return id;
}

const body = (value, where, limit = 4000) => str(value, limit, where, { required: true }).replace(/\r\n?/g, '\n');

export function checkGlossary(raw, where = 'Glossary') {
  const terms = list(raw, where, 0, 24).map((entry, i) => {
    const at = `${where}[${i}]`;
    return { term: str(entry?.term, 100, `${at}.term`, { required: true }),
      definition: body(entry?.definition, `${at}.definition`, 1000) };
  });
  if (new Set(terms.map(({ term }) => term.normalize('NFKC').toLowerCase())).size !== terms.length)
    throw new Error(`${where} repeats a term`);
  return terms;
}

/** A figure checked, in its stored form, plus its live form for computing keys. */
function figure(raw, where) {
  const spec = figureSpec(raw, where);
  return { spec, json: figureJson(spec) };
}

function question(raw, where, seen, fallback, open = false) {
  if (!raw || typeof raw !== 'object') throw new Error(`${where} must be an object`);
  const base = { id: idOf(raw.id, fallback, seen, where), type: raw.type, prompt: body(raw.prompt, `${where}.prompt`, 2000),
    explanation: str(raw.explanation, 1200, `${where}.explanation`), quote: str(raw.quote, 400, `${where}.quote`),
    ...(raw.objective ? { objective: str(raw.objective, 40, `${where}.objective`) } : {}),
    ...(raw.idea ? { idea: str(raw.idea, 40, `${where}.idea`) } : {}) };
  if (raw.type === 'open' && open) {
    return { ...base, rubric: body(raw.rubric, `${where}.rubric`, 1000), answer: body(raw.answer, `${where}.answer`, 1500) };
  }
  if (raw.type === 'choice') {
    const choices = list(raw.choices, `${where}.choices`, 2, 6).map((c, i) => str(c, 400, `${where}.choices[${i}]`, { required: true }));
    if (new Set(choices).size !== choices.length) throw new Error(`${where}.choices repeat a choice`);
    const answer = num(raw.answer, `${where}.answer`, { min: 0, max: choices.length - 1 });
    if (!Number.isInteger(answer)) throw new Error(`${where}.answer must be the index of the right choice`);
    const fig = raw.figure == null ? null : figure(raw.figure, `${where}.figure`).json;
    return { ...base, choices, answer, ...(fig ? { figure: fig } : {}) };
  }
  if (raw.type === 'numeric') {
    const answer = num(raw.answer, `${where}.answer`);
    const fig = raw.figure == null ? null : figure(raw.figure, `${where}.figure`).json;
    return { ...base, answer, tolerance: raw.tolerance == null ? Math.abs(answer) * 0.01 : Math.abs(num(raw.tolerance, `${where}.tolerance`)),
      unit: str(raw.unit, 24, `${where}.unit`), ...(fig ? { figure: fig } : {}) };
  }
  if (raw.type === 'read' || raw.type === 'set') {
    const { spec, json } = figure(raw.figure, `${where}.figure`);
    const names = [...spec.inputs.map((x) => x.name), ...spec.derived.map((d) => d.name)];
    const at = {};
    for (const x of spec.inputs) {
      if (raw.at?.[x.name] != null) at[x.name] = num(raw.at[x.name], `${where}.at.${x.name}`, { min: x.min, max: x.max });
    }
    if (raw.type === 'read') {
      if (!names.includes(raw.ask)) throw new Error(`${where}.ask must name one of the figure's values`);
      const answer = evaluate(spec.inputs, spec.derived, at)[raw.ask];
      if (!Number.isFinite(answer)) throw new Error(`${where}: the figure gives no number for ${raw.ask} at these settings`);
      return { ...base, figure: json, at, ask: raw.ask, answer, tolerance: raw.tolerance == null ? Math.abs(answer) * 0.01 + 1e-9 : Math.abs(num(raw.tolerance, `${where}.tolerance`)),
        unit: str(raw.unit, 24, `${where}.unit`) };
    }
    const t = raw.target || {};
    if (!names.includes(t.value)) throw new Error(`${where}.target.value must name one of the figure's values`);
    if (!spec.inputs.length) throw new Error(`${where}: a “set” question needs a slider to move`);
    const target = { value: t.value, equals: num(t.equals, `${where}.target.equals`),
      tolerance: Math.abs(num(t.tolerance ?? 0, `${where}.target.tolerance`)) };
    if (!reachable(spec, target)) throw new Error(`${where}: no slider setting brings ${t.value} to ${target.equals}`);
    return { ...base, figure: json, at, target };
  }
  throw new Error(`${where}.type must be choice, numeric, read or set`);
}

/** Whether some setting of the sliders meets a target — searched on the sliders' own steps. */
function reachable(spec, target) {
  const grids = spec.inputs.map((x) => {
    const n = Math.min(400, Math.round((x.max - x.min) / x.step));
    return Array.from({ length: n + 1 }, (_, i) => Math.min(x.max, x.min + i * ((x.max - x.min) / n)));
  });
  const budget = 20000;
  const total = grids.reduce((n, g) => n * g.length, 1);
  const stride = Math.max(1, Math.floor(total / budget));
  for (let k = 0; k < total; k += stride) {
    const set = {};
    let rest = k;
    spec.inputs.forEach((x, i) => { set[x.name] = grids[i][rest % grids[i].length]; rest = Math.floor(rest / grids[i].length); });
    if (Math.abs(evaluate(spec.inputs, spec.derived, set)[target.value] - target.equals) <= target.tolerance + 1e-9) return true;
  }
  return false;
}

function step(raw, where, seen, fallback) {
  if (!raw || typeof raw !== 'object') throw new Error(`${where} must be an object`);
  if (raw.type === 'read') return { type: 'read', body: body(raw.body, `${where}.body`) };
  if (raw.type === 'quote') return { type: 'quote', text: body(raw.text, `${where}.text`, 800), source: str(raw.source, 200, `${where}.source`) };
  if (raw.type === 'figure') {
    return { type: 'figure', figure: figure(raw.figure, `${where}.figure`).json, body: str(raw.body, 2000, `${where}.body`),
      task: str(raw.task, 300, `${where}.task`) };
  }
  if (raw.type === 'check') return { type: 'check', question: question(raw.question, `${where}.question`, seen, fallback) };
  if (raw.type === 'visual') return { type: 'visual', visual: visualSpec(raw.visual, `${where}.visual`) };
  throw new Error(`${where}.type must be read, figure, visual, check or quote`);
}

/** A Dynamic lesson or practice set: its stable parts checked like any course content. */
function dynamicItem(it, at, id, title, seen) {
  const aim = str(it.aim, 400, `${at}.aim`, { required: true });
  if (it.kind === 'lesson') {
    const ideaIds = new Set();
    const ideas = list(it.ideas, `${at}.ideas`, 1, 8).map((d, k) => ({ id: idOf(d?.id, `${id}-i${k + 1}`, ideaIds, `${at}.ideas[${k}]`),
      text: body(d?.text, `${at}.ideas[${k}].text`, 2000), example: str(d?.example, 2000, `${at}.ideas[${k}].example`),
      media: list(d?.media, `${at}.ideas[${k}].media`, 0, 3).map((m, j) => {
        if (!['figure', 'visual', 'quote'].includes(m?.type)) throw new Error(`${at}.ideas[${k}].media[${j}] must be a figure, visual or quote`);
        return step(m, `${at}.ideas[${k}].media[${j}]`, seen, `${id}-i${k + 1}-m${j + 1}`);
      }) }));
    const checks = list(it.checks, `${at}.checks`, 1, 16).map((q, k) => question(q, `${at}.checks[${k}]`, seen, `${id}-c${k + 1}`));
    for (const q of checks) if (q.idea && !ideaIds.has(q.idea)) throw new Error(`${q.id}.idea names an idea the lesson does not have`);
    if (checks.some((q) => q.type === 'set' || q.type === 'read')) throw new Error(`${at}.checks are choice or numeric questions`);
    return { id, kind: 'lesson', approach: 'dynamic', title, minutes: Math.round(num(it.minutes ?? 10, `${at}.minutes`, { min: 1, max: 60 })),
      aim, ideas, checks, misconceptions: list(it.misconceptions, `${at}.misconceptions`, 0, 6).map((m, k) => str(m, 300, `${at}.misconceptions[${k}]`, { required: true })),
      notes: str(it.notes, 4000, `${at}.notes`) };
  }
  if (it.kind === 'practice') {
    const bank = list(it.bank, `${at}.bank`, 2, 30).map((q, k) => question(q, `${at}.bank[${k}]`, seen, `${id}-q${k + 1}`));
    const written = list(it.written, `${at}.written`, 0, 4).map((q, k) => question({ ...q, type: 'open' }, `${at}.written[${k}]`, seen, `${id}-w${k + 1}`, true));
    const count = Math.round(num(it.count ?? Math.min(5, bank.length), `${at}.count`, { min: 2, max: 10 }));
    if (count > bank.length) throw new Error(`${at}.count asks for more questions than its bank holds`);
    return { id, kind: 'practice', approach: 'dynamic', title, aim, bank, written, count };
  }
  throw new Error(`${at}.kind must be lesson or practice`);
}

/** A course, checked and normalised; throws a sentence naming the first thing wrong. */
export function checkCourse(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('A course must be an object');
  if (raw.format != null && raw.format !== FORMAT) throw new Error('This is not an Integra course');
  if (raw.version != null && raw.version > VERSION) throw new Error('This course needs a newer Integra');
  const seen = new Set();
  let n = 0;
  const mode = raw.mode === 'dynamic' ? 'dynamic' : 'fixed';
  const units = list(raw.units, 'units', 1, COURSE_LIMITS.units).map((u, ui) => {
    const where = `units[${ui}]`;
    const unit = { id: idOf(u?.id, `u${ui + 1}`, seen, where), title: str(u?.title, 120, `${where}.title`, { required: true }),
      summary: str(u.summary, 400, `${where}.summary`) };
    const glossary = checkGlossary(u.glossary, `${where}.glossary`);
    if (glossary.length) unit.glossary = glossary;
    unit.items = list(u.items, `${where}.items`, 1, COURSE_LIMITS.itemsPerUnit).map((it, ii) => {
      const at = `${where}.items[${ii}]`;
      n += 1;
      const id = idOf(it?.id, `${unit.id}-${ii + 1}`, seen, at);
      const title = str(it?.title, 120, `${at}.title`, { required: true });
      if (it.kind === 'reading') {
        if (it.approach === 'dynamic') throw new Error(`${at}: reading pages are written reference material`);
        return { id, kind: 'reading', title, sections: list(it.sections, `${at}.sections`, 1, 12).map((section, k) => ({
          title: str(section?.title, 120, `${at}.sections[${k}].title`, { required: true }),
          body: body(section?.body, `${at}.sections[${k}].body`, 6000),
        })) };
      }
      const objectives = it.objectives == null ? undefined : list(it.objectives, `${at}.objectives`, 0, 8).map((o, k) => str(o, 40, `${at}.objectives[${k}]`, { required: true }));
      const tagged = (item) => (objectives ? { ...item, objectives } : item);
      if (it.approach === 'dynamic') {
        if (mode !== 'dynamic') throw new Error(`${at}: a part AI teaches belongs in a Dynamic course; a Fixed course works without AI`);
        return tagged(dynamicItem(it, at, id, title, seen));
      }
      // An aim and misconceptions are optional on a Fixed lesson; switching it to Dynamic uses them.
      const design = {
        ...(it.aim ? { aim: str(it.aim, 400, `${at}.aim`) } : {}),
        ...(it.misconceptions?.length ? { misconceptions: list(it.misconceptions, `${at}.misconceptions`, 0, 6).map((m, k) => str(m, 300, `${at}.misconceptions[${k}]`, { required: true })) } : {}),
      };
      if (it.kind === 'lesson') {
        return tagged({ id, kind: 'lesson', title, ...design, minutes: Math.round(num(it.minutes ?? 5, `${at}.minutes`, { min: 1, max: 60 })),
          steps: list(it.steps, `${at}.steps`, 1, 30).map((s, si) => step(s, `${at}.steps[${si}]`, seen, `${id}-c${si + 1}`)) });
      }
      if (it.kind === 'practice') {
        return tagged({ id, kind: 'practice', title, ...(design.aim ? { aim: design.aim } : {}),
          questions: list(it.questions, `${at}.questions`, 1, 20).map((q, qi) => question(q, `${at}.questions[${qi}]`, seen, `${id}-q${qi + 1}`)) });
      }
      throw new Error(`${at}.kind must be reading, lesson or practice`);
    });
    return unit;
  });
  if (n > COURSE_LIMITS.items) throw new Error(`A course may hold at most ${COURSE_LIMITS.items} activities`);
  const objectives = list(raw.objectives, 'objectives', 0, 60).map((o, i) => ({
    id: idOf(o?.id, `o${i + 1}`, new Set(), `objectives[${i}]`), text: str(o?.text, 300, `objectives[${i}].text`, { required: true }),
    prerequisites: list(o?.prerequisites, `objectives[${i}].prerequisites`, 0, 8).map((p, k) => str(p, 40, `objectives[${i}].prerequisites[${k}]`, { required: true })) }));
  const known = new Set(objectives.map((o) => o.id));
  if (known.size !== objectives.length) throw new Error('objectives repeat an id');
  for (const o of objectives) if (o.prerequisites.some((p) => !known.has(p) || p === o.id)) throw new Error(`objectives: “${o.id}” names an unknown prerequisite`);
  for (const u of units) for (const it of u.items) {
    if (it.objectives?.some((o) => !known.has(o))) throw new Error(`${it.id}.objectives names an objective the course does not list`);
    for (const q of itemQuestions(it)) if (q.objective && !known.has(q.objective)) throw new Error(`${q.id}.objective names an objective the course does not list`);
  }
  const visuals = units.some(u => u.items.some(it => it.steps?.some(s => s.type === 'visual')));
  const expanded = n > 120 || raw.notes?.length > 12 || units.some(u => u.glossary?.length || u.items.length > 12 || u.items.some(it => it.kind === 'reading'));
  return {
    format: FORMAT, version: expanded ? VERSION : mode === 'dynamic' || objectives.length ? 3 : visuals ? 2 : 1, mode, objectives,
    id: typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : null,
    title: str(raw.title, 120, 'title', { required: true }), summary: str(raw.summary, 600, 'summary'),
    subject: str(raw.subject, 80, 'subject'), level: str(raw.level, 80, 'level'), author: str(raw.author, 120, 'author'),
    passMark: raw.passMark == null ? 70 : Math.round(num(raw.passMark, 'passMark', { min: 50, max: 100 })),
    sources: list(raw.sources, 'sources', 0, 40).map((s, i) => ({ name: str(s?.name ?? s, 200, `sources[${i}]`, { required: true }) })),
    // What the writer left out and why (courseWriter.js), shown on the course's page.
    // A course written with AI stays a draft until a person has reviewed and approved it.
    status: raw.status === 'draft' ? 'draft' : 'ready',
    notes: list(raw.notes, 'notes', 0, expanded ? 128 : 12).map((t, i) => str(t, expanded ? 2200 : 400, `notes[${i}]`)).filter(Boolean),
    units,
  };
}

/** Every lesson and practice set, in order, with its unit. */
/** Every question an item holds: steps' checks, a set's questions, a Dynamic part's checks, bank and prompts. */
export function itemQuestions(item) {
  if (item.kind === 'reading') return [];
  if (item.approach === 'dynamic') return item.kind === 'lesson' ? item.checks : [...item.bank, ...item.written];
  return item.kind === 'practice' ? item.questions : item.steps.filter((s) => s.type === 'check').map((s) => s.question);
}

export function itemsOf(course) {
  return course.units.flatMap((unit) => unit.items.map((item) => ({ unit, item })));
}

/** Every question in a course by id: lesson checks and practice questions. */
export function questionsOf(course) {
  const out = new Map();
  for (const { item } of itemsOf(course)) {
    for (const q of itemQuestions(item)) out.set(q.id, q);
  }
  return out;
}

/** The course as the page gets it before answering: keys and explanations stay in the main process. */
export function publicCourse(course) {
  const strip = ({ answer, explanation, quote, rubric, ...q }) => q;
  const dynamic = (it) => (it.kind === 'lesson' ? { ...it, checks: it.checks.map(strip) } : { ...it, bank: it.bank.map(strip), written: it.written.map(strip) });
  return { ...course, units: course.units.map((u) => ({ ...u, items: u.items.map((it) => (it.kind === 'reading' ? it : it.approach === 'dynamic' ? dynamic(it) : it.kind === 'practice'
    ? { ...it, questions: it.questions.map(strip) }
    : { ...it, steps: it.steps.map((s) => (s.type === 'check' ? { ...s, question: strip(s.question) } : s)) })) })) };
}

/** A typed number: `12`, `-0.5`, `1,200`, `3/4`, `40%` (as 40). */
export function numberOf(value) {
  const s = String(value ?? '').trim().replace(/,/g, '');
  const fraction = /^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (fraction) return Number(fraction[2]) ? Number(fraction[1]) / Number(fraction[2]) : NaN;
  const percent = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(s);
  if (percent) return Number(percent[1]);
  return s === '' ? NaN : Number(s);
}

/**
 * One answer marked: `{ correct, shown, explanation, quote }`, where `shown` is the right answer
 * in words. A `set` answer is the slider values the learner left the figure at.
 */
export function grade(q, response) {
  let correct = false;
  let right = '';
  if (q.type === 'choice') {
    correct = String(response ?? '').trim() !== '' && Number(response) === q.answer;
    right = q.choices[q.answer];
  } else if (q.type === 'numeric' || q.type === 'read') {
    const n = numberOf(response);
    correct = Number.isFinite(n) && Math.abs(n - q.answer) <= q.tolerance + 1e-9 * Math.max(1, Math.abs(q.answer));
    right = `${shown(q.answer, 4)}${q.unit ? ` ${q.unit}` : ''}`;
  } else if (q.type === 'open') {
    // A written answer is assessed against its rubric by AI, later if need be — never by comparison.
    return { correct: null, pending: true, shown: '', explanation: q.explanation || '', quote: q.quote || '' };
  } else if (q.type === 'set') {
    const spec = figureSpec(q.figure);
    const set = {};
    for (const x of spec.inputs) {
      const v = response?.[x.name] == null ? NaN : Number(response[x.name]);
      set[x.name] = Number.isFinite(v) ? Math.min(x.max, Math.max(x.min, v)) : q.at?.[x.name] ?? x.value;
    }
    const got = evaluate(spec.inputs, spec.derived, set)[q.target.value];
    correct = Math.abs(got - q.target.equals) <= q.target.tolerance + 1e-9;
    right = `${q.target.value} = ${shown(q.target.equals, 4)}`;
  }
  return { correct, shown: right, explanation: q.explanation || '', quote: q.quote || '' };
}
