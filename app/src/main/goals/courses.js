'use strict';
/*
 * Courses, kept beside plans in Application Support/Integra/goals/:
 *
 *   courses/<id>.json    a course as written — checked by courseFormat.checkCourse, never edited here
 *   progress/<id>.json   this person's way through it: lessons finished, checks answered, practice attempts
 *   learning/<id>.json   this person's private learning record (learningModel.js): evidence from
 *                        each answer, hints asked for, and the Dynamic parts AI taught them —
 *                        sessions, practice written for them, written answers and assessments.
 *                        Never sent anywhere
 *   removed/             a removed course and its progress, kept
 *
 * A course is reusable: the same file can go to a whole class, so it holds no one's progress, and
 * opening a newer copy of a course keeps the progress made on the old one wherever its lessons
 * and questions kept their ids.
 *
 * Answers are marked here. The page receives a course without its keys (publicCourse) and asks
 * for each answer to be marked, so it can neither read a key ahead nor mark itself.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const appFiles = require('../appFiles');

const format = () => import('../../renderer/js/courseFormat.js');
const model = () => import('../../renderer/js/learningModel.js');
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/i;
const MAX_FILE = 4 * 1024 * 1024;

const blank = () => ({ lessons: {}, checks: {}, practice: {}, started: Date.now() });
const blankLearning = () => ({ v: 1, evidence: [], quick: null, hinted: {}, sessions: {}, sets: {}, explained: {} });
const MAX_EVIDENCE = 4000;

class CourseStore {
  /** `linear` false: any lesson or set may be taken in any order (a course shared with a group). */
  constructor(base, { linear = true } = {}) {
    this.dir = path.join(base, 'goals');
    this.linear = linear;
    this.queue = Promise.resolve();
  }

  file(kind, id) {
    if (!ID.test(String(id))) throw new Error('That course does not exist');
    return path.join(this.dir, kind, `${id}.json`);
  }
  /** One write at a time, as the plan store does. */
  serial(fn) { const run = this.queue.then(fn); this.queue = run.catch(() => {}); return run; }

  async course(id) {
    const raw = await appFiles.readJson(this.file('courses', id), () => null);
    if (!raw) throw new Error('That course does not exist');
    return (await format()).checkCourse(raw);
  }
  progress(id) { return appFiles.readJson(this.file('progress', id), blank, { valid: (v) => v && typeof v === 'object' }); }
  saveProgress(id, progress) { return appFiles.writeText(this.file('progress', id), JSON.stringify(progress)); }
  learning(id) { return appFiles.readJson(this.file('learning', id), blankLearning, { valid: (v) => v?.v === 1 && Array.isArray(v.evidence) }); }
  saveLearning(id, record) { return appFiles.writeText(this.file('learning', id), JSON.stringify(record)); }

  /**
   * Answers in a Dynamic course as evidence: one row per objective the question tests. A hint asked
   * for this question since its last answer makes the answer assisted. A Fixed course keeps none.
   * Call inside `serial`.
   */
  async evidence(id, course, rows) {
    if (course.mode !== 'dynamic') return;
    const { questionMap } = await model();
    const map = questionMap(course), record = await this.learning(id), at = Date.now();
    for (const row of rows) {
      const hit = map.get(row.question);
      const assisted = row.assisted ?? Boolean(record.hinted[row.question]);
      delete record.hinted[row.question];
      for (const objective of hit?.objectives || row.objectives || []) {
        record.evidence.push({ id: crypto.randomBytes(6).toString('hex'), at, objective, question: row.question, item: hit?.item.id || row.item || null,
          source: row.source, correct: row.correct, assisted, ...(row.sure === false ? { sure: false } : {}), ...(row.extra || {}) });
      }
    }
    record.evidence = record.evidence.slice(-MAX_EVIDENCE);
    await this.saveLearning(id, record);
  }

  /** Every course with how far along it is, for the shelf. */
  async list() {
    const names = (await appFiles.list(path.join(this.dir, 'courses')).catch(() => [])).filter((n) => n.endsWith('.json'));
    const out = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      try { out.push(await this.summary(await this.course(id), await this.progress(id))); } catch { /* unreadable: left out */ }
    }
    return out.sort((a, b) => (b.touched || 0) - (a.touched || 0));
  }

  async summary(course, progress) {
    const { itemsOf } = await format();
    const items = itemsOf(course);
    const done = items.filter(({ item }) => progress.lessons[item.id]?.done || progress.practice[item.id]?.passed).length;
    const next = items.find(({ item }) => !(progress.lessons[item.id]?.done || progress.practice[item.id]?.passed));
    return { id: course.id, title: course.title, summary: course.summary, subject: course.subject, level: course.level, status: course.status, mode: course.mode,
      author: course.author, units: course.units.length, items: items.length, done,
      next: next ? { id: next.item.id, title: next.item.title, kind: next.item.kind } : null, touched: progress.touched || progress.started };
  }

  /** A course for the page — without its keys — and this person's progress through it. */
  async open(id) {
    const { publicCourse } = await format();
    const course = await this.course(id);
    return { course: publicCourse(course), progress: await this.progress(id) };
  }

  /** A course from a file or the sample: checked, given an id if it has none, saved. */
  add(raw, guard = () => {}) {
    return this.serial(async () => {
      const { checkCourse } = await format();
      const course = checkCourse(raw);
      course.id = course.id || crypto.randomBytes(5).toString('hex');
      if (Buffer.byteLength(JSON.stringify(course)) > MAX_FILE) throw new Error('That course is larger than 4 MB; use fewer or smaller images');
      guard(); await appFiles.writeText(this.file('courses', course.id), JSON.stringify(course), { guard });
      return this.summary(course, await this.progress(course.id));
    });
  }

  async addFile(file) {
    const stat = await fs.stat(file);
    if (stat.size > MAX_FILE) throw new Error('That course file is larger than 4 MB');
    let raw;
    try { raw = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw new Error('That file is not an Integra course'); }
    return this.add(raw);
  }

  remove(id) {
    return this.serial(async () => {
      const stamp = Date.now();
      const kept = (name) => path.join(this.dir, 'removed', name);
      if (!await appFiles.move(this.file('courses', id), kept(`course-${id}-${stamp}.json`))) throw new Error('That course is not here');
      await appFiles.move(this.file('progress', id), kept(`course-${id}-progress-${stamp}.json`)).catch(() => {});
      await appFiles.move(this.file('learning', id), kept(`course-${id}-learning-${stamp}.json`)).catch(() => {});
    });
  }

  /** The whole course, keys and explanations included, for the person reviewing it before it is handed out. */
  async full(id) { return this.course(id); }

  /**
   * A reviewer's cuts: whole lessons or practice sets (`item`), lesson steps (`item` + `step`) or
   * practice questions (`question`). The course is checked again after, and must still have something in it.
   */
  cut(id, cuts = []) {
    return this.serial(async () => {
      const { checkCourse } = await format();
      const course = await this.course(id);
      const list = Array.isArray(cuts) ? cuts.slice(0, 200) : [];
      const gone = (pred) => list.some(pred);
      course.units = course.units.map((u) => ({ ...u, items: u.items
        .filter((it) => !gone((c) => c.item === it.id && c.step == null))
        .map((it) => (it.kind === 'reading' ? it : it.approach === 'dynamic' ? (it.kind === 'lesson' ? { ...it, checks: it.checks.filter((q) => !gone((c) => c.question === q.id)) }
            : { ...it, bank: it.bank.filter((q) => !gone((c) => c.question === q.id)), written: it.written.filter((q) => !gone((c) => c.question === q.id)) })
          : it.kind === 'lesson'
          ? { ...it, steps: it.steps.filter((st, k) => !gone((c) => c.item === it.id && c.step === k)) }
          : { ...it, questions: it.questions.filter((q) => !gone((c) => c.question === q.id)) }))
        .filter((it) => (it.kind === 'reading' || it.approach === 'dynamic' || (it.kind === 'lesson' ? it.steps.length : it.questions.length))) })).filter((u) => u.items.length);
      if (!course.units.length) throw new Error('That would leave the course empty');
      const checked = checkCourse(course);
      await appFiles.writeText(this.file('courses', id), JSON.stringify(checked));
      return checked;
    });
  }

  reviseReference(id, { unitId, itemId, entries } = {}) {
    return this.serial(async () => {
      const course = await this.course(id);
      if (course.status !== 'draft') throw new Error('Only draft reference material can be edited');
      const unit = course.units.find(u => u.id === unitId);
      if (!unit || !Array.isArray(entries)) throw new Error('Choose a unit and provide its reference text');
      if (itemId != null) {
        const page = unit.items.find(i => i.id === itemId && i.kind === 'reading');
        if (!page) throw new Error('That reading page does not exist');
        page.sections = entries;
      } else unit.glossary = entries;
      const checked = (await format()).checkCourse(course);
      const text = JSON.stringify(checked);
      if (Buffer.byteLength(text) > MAX_FILE) throw new Error('That course is larger than 4 MB');
      await appFiles.writeText(this.file('courses', id), text);
      return checked;
    });
  }

  /** A draft approved by the person who reviewed it: from now on it can be exported and handed out. */
  approve(id) {
    return this.serial(async () => {
      const course = await this.course(id);
      course.status = 'ready';
      await appFiles.writeText(this.file('courses', id), JSON.stringify(course));
      return this.summary(course, await this.progress(id));
    });
  }

  /** The course file to hand out: the course alone, never anyone's progress. Drafts are not handed out. */
  /** The course as a file: its whole design, Fixed or Dynamic, and never anyone's learning. */
  async exported(id) {
    const course = await this.course(id);
    if (course.status === 'draft') throw new Error('Review and approve this course before sharing it');
    return JSON.stringify(course, null, 1);
  }

  /** Whether an item is open to this person: the first is, and each after the one before is finished. */
  async unlocked(course, progress, itemId) {
    const { itemsOf } = await format();
    const items = itemsOf(course);
    const at = items.findIndex(({ item }) => item.id === itemId);
    if (at < 0) throw new Error('That lesson is not in this course');
    // A Dynamic course is steered by suggestions, not locks; a shared one lets learners study ahead.
    if (!this.linear || course.mode === 'dynamic') return true;
    const finished = ({ item }) => progress.lessons[item.id]?.done || progress.practice[item.id]?.passed;
    return at === 0 || items.slice(0, at).every(finished);
  }

  /** A check inside a lesson, marked; the first answer to each is the one remembered. */
  check(id, questionId, response) {
    return this.serial(async () => {
      const { questionsOf, grade } = await format();
      const course = await this.course(id);
      const q = questionsOf(course).get(String(questionId));
      if (!q) throw new Error('That question is not in this course');
      const result = grade(q, response);
      const progress = await this.progress(id);
      const seen = progress.checks[q.id];
      progress.checks[q.id] = { first: seen ? seen.first : result.correct, correct: result.correct, tries: (seen?.tries || 0) + 1, at: Date.now() };
      progress.touched = Date.now();
      await this.saveProgress(id, progress);
      // Only a check's first try is evidence: a second try after seeing feedback is not unassisted.
      if (!seen) await this.evidence(id, course, [{ question: q.id, correct: result.correct, source: 'check' }]);
      return result;
    });
  }

  /** Where a learner is in a lesson; `done` when its last step is finished. */
  step(id, itemId, index, done = false) {
    return this.serial(async () => {
      const course = await this.course(id);
      const progress = await this.progress(id);
      if (!(await this.unlocked(course, progress, itemId))) throw new Error('Finish the lessons before this one first');
      const was = progress.lessons[itemId] || {};
      progress.lessons[itemId] = { step: Math.max(0, Number(index) || 0), done: was.done || (done ? Date.now() : null) };
      progress.touched = Date.now();
      await this.saveProgress(id, progress);
      return progress;
    });
  }

  /** A course's design replaced by its owner (converting it, or letting AI teach a part); progress is kept. */
  replace(id, raw) {
    return this.serial(async () => {
      const { checkCourse } = await format();
      const course = checkCourse({ ...raw, id });
      await appFiles.writeText(this.file('courses', id), JSON.stringify(course));
      return this.summary(course, await this.progress(id));
    });
  }

  /** A set AI composed for this learner, marked by the caller (curricula/learning.js), kept like any attempt. */
  practiced(id, itemId, attempt) {
    return this.serial(async () => {
      const progress = await this.progress(id);
      const was = progress.practice[itemId] || { attempts: [] };
      progress.practice[itemId] = { attempts: [...was.attempts, attempt].slice(-50), passed: was.passed || (attempt.pass ? attempt.at : null) };
      progress.touched = Date.now();
      await this.saveProgress(id, progress);
      return progress;
    });
  }

  /** A practice set, marked whole: passed at the course's pass mark, every attempt kept. */
  submit(id, itemId, answers = {}) {
    return this.serial(async () => {
      const { itemsOf, grade } = await format();
      const course = await this.course(id);
      const progress = await this.progress(id);
      const hit = itemsOf(course).find(({ item }) => item.id === itemId && item.kind === 'practice' && item.approach !== 'dynamic');
      if (!hit) throw new Error('That practice set is not in this course');
      if (!(await this.unlocked(course, progress, itemId))) throw new Error('Finish the lessons before this one first');
      const results = {};
      for (const q of hit.item.questions) results[q.id] = grade(q, answers?.[q.id]);
      const score = Object.values(results).filter((r) => r.correct).length;
      const total = hit.item.questions.length;
      const attempt = { at: Date.now(), score, total, pass: (score / total) * 100 >= course.passMark, results };
      const was = progress.practice[itemId] || { attempts: [] };
      progress.practice[itemId] = { attempts: [...was.attempts, { at: attempt.at, score, total, pass: attempt.pass }].slice(-50),
        passed: was.passed || (attempt.pass ? attempt.at : null) };
      progress.touched = Date.now();
      await this.saveProgress(id, progress);
      await this.evidence(id, course, hit.item.questions.map((q) => ({ question: q.id, correct: results[q.id].correct, source: 'practice' })));
      return { attempt, progress, passMark: course.passMark };
    });
  }
}

module.exports = { CourseStore };
