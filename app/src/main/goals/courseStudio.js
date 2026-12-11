'use strict';
// The host orchestrates small jobs, stores confirmed work, and installs one ordinary offline course.
const path = require('node:path');
const { capture, assertCurrent } = require('../vaultBoundary');
const { CourseDrafts } = require('./courseDrafts');
const { checkOutline, checkUnitOutline, courseJobs } = require('./courseOutline');
const { sourceContext, continuity, digest } = require('./courseContext');
const { unitFaults, withoutIds, keepTrueQuotes } = require('./courseWriter');
const { reviewCourse } = require('./courseReview');
const { writeVisuals, visualValues } = require('./courseVisualJobs');
const LONG = { timeout: 10 * 60000 };
const size = (value, fallback, min, max) => Math.round(Math.min(max, Math.max(min, Number.isFinite(Number(value)) && value != null ? Number(value) : fallback)));
const squash = text => String(text || '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").split(/\s+/).join(' ').trim();
function distinctChoices(item) {
  let removed = 0;
  const questions = item.approach === 'dynamic' ? (item.kind === 'practice' ? item.bank : item.checks)
    : item.kind === 'practice' ? item.questions : item.steps?.map(s => s.question).filter(Boolean);
  for (const q of questions || []) {
    if (q?.type !== 'choice' || !Array.isArray(q.choices) || !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.choices.length) continue;
    const unique = [...new Set(q.choices)];
    if (unique.length >= 2 && unique.length !== q.choices.length) {
      const key = q.choices[q.answer]; removed += q.choices.length - unique.length;
      q.choices = unique; q.answer = unique.indexOf(key);
    }
  }
  return removed;
}
function courseStudio({ engine, store, material, vault, drafts = new CourseDrafts(path.dirname(store.dir)) }) {
  const active = new Set();
  async function access() {
    const owner = capture(vault);
    await engine.identity.resolve(owner.root); assertCurrent(vault, owner);
    return { owner, scope: path.basename(engine.identity.file(owner.root), '.json'), guard: () => assertCurrent(vault, owner) };
  }
  async function available() {
    const { settings = {} } = await engine.settings();
    if (!settings.model) return { ok: false, reason: 'Choose a writing model in Settings → AI.' };
    if (settings.provider === 'local' && !engine.localModels?.pathOf(settings.model)) return { ok: false, reason: 'Download the selected model in Settings → AI → Local models.' };
    return { ok: true, model: settings.model, compactOnly: settings.provider === 'local' };
  }
  async function connection(a) {
    a.guard();
    const supported = await engine.request('courses.capabilities', {}, LONG); a.guard();
    if (!supported.staged || !supported.visualPlans) throw new Error('This course writer needs the current Integra engine');
    if (a.dynamic && !supported.dynamic) throw new Error('Writing a Dynamic course needs the current Integra engine');
    if (a.expanded && !supported.readingPages) throw new Error('Update the Integra engine to use the expanded curriculum builder');
    const epoch = engine.generation;
    return () => { a.guard(); if (epoch !== engine.generation) throw new Error('Assistant session changed; resume the course draft'); };
  }
  async function locked(id, a, work) {
    if (active.has(id)) throw new Error('That course draft is already running');
    active.add(id);
    try { return await work(); }
    catch (e) {
      try { a.guard(); const r = await drafts.read(id, a.scope); await drafts.update(id, a.scope, r.revision, v => { v.error = e.message; }, a.guard); } catch { /* last confirmed stage remains */ }
      throw e;
    } finally { active.delete(id); }
  }
  async function outline(id, a, progress) {
    let r = await drafts.read(id, a.scope); a.guard();
    if (r.outline) return view(r);
    const layout = r.input.layout;
    const guard = await connection({ ...a, dynamic: r.input.mode === 'dynamic', expanded: Boolean(layout) });
    const save = async change => { r = await drafts.update(id, a.scope, r.revision, change, guard); };
    let planned = r.planning?.outline;
    if (!planned) {
      progress('Planning the course outline…');
      const sources = sourceContext(r.input.sources, r.input.request);
      const reply = await engine.request('courses.outline', { request: r.input.request, sources,
        units: r.input.units, level: r.input.level, compact: true, ...(layout ? { expanded: true } : {}) }, LONG); guard();
      planned = reply.outline;
      if (layout) {
        if (!Array.isArray(planned?.units) || planned.units.length !== r.input.units) throw new Error('The course outline did not include the requested number of units');
        await save(v => { v.planning = { outline: planned, units: [] }; });
      }
    }
    if (layout) {
      for (let i = r.planning.units.length; i < planned.units.length; i++) {
        const unit = planned.units[i];
        progress(`Planning lessons and readings · unit ${i + 1} of ${planned.units.length}`);
        const mine = unit.sources?.length ? r.input.sources.filter(s => unit.sources.includes(s.name)) : r.input.sources;
        const reply = await engine.request('courses.unitOutline', {
          request: r.input.request, course: planned.title, unit, unitTitles: planned.units.map(u => u.title), index: i,
          layout, level: r.input.level, compact: true, sources: sourceContext(mine, `${unit.title} ${unit.summary}`),
        }, LONG); guard();
        if (reply.lessons?.length !== layout.lessons || reply.readings?.length !== layout.readings)
          throw new Error(`Unit ${i + 1} did not include the requested lessons and reading pages`);
        const entry = checkUnitOutline({ ...unit, lessons: reply.lessons, readings: reply.readings, practice: reply.practice, glossary: layout.glossary },
          i, r.input.sources, r.input.mode, true);
        await save(v => { v.planning.units.push(entry); v.error = ''; });
      }
      planned = { ...planned, units: r.planning.units };
    }
    const checked = checkOutline(planned, r.input.sources, r.input.mode, Boolean(layout));
    await save(v => { v.outline = checked; v.error = ''; delete v.planning; });
    return view(r);
  }
  const view = r => ({ id: r.id, revision: r.revision, outline: r.outline, approved: r.approved, courseId: r.courseId, mode: r.input.mode || 'fixed',
    sources: r.input.sources.map(s => ({ name: s.name })), compact: r.input.compact, expanded: Boolean(r.input.layout), error: r.error,
    completed: Object.keys(r.jobs).length });

  async function prepare(input, progress = () => {}) {
    const a = await access(), status = await available(); a.guard();
    if (!status.ok) throw new Error(status.reason);
    const request = String(input?.request || '').trim();
    if (!request || request.length > 8000) throw new Error('Describe the course in 1–8,000 characters');
    if (status.compactOnly && input.figures) throw new Error('Downloaded models use readings and quizzes; turn off interactive figures');
    const sources = await material(input.sources, a.owner); a.guard();
    const { visualSpec } = await import('../../renderer/js/courseVisualSpec.js'); a.guard();
    if (!Array.isArray(input.images || []) || (input.images || []).length > 3) throw new Error('Choose at most three course images');
    const images = (input.images || []).map((image, i) => ({ id: `image-${i + 1}`, ...visualSpec({ ...image, kind: 'image', purpose: 'Source image for the course' }) }));
    const used = new Set();
    for (const s of sources) { const base = String(s.name || 'Source').slice(0, 190); s.name = base; let n = 1; while (used.has(s.name)) s.name = `${base} (${++n})`; used.add(s.name); }
    const expanded = ['lessonsPerUnit', 'readingPages', 'glossary'].some(key => Object.hasOwn(input, key));
    const layout = expanded ? { lessons: size(input.lessonsPerUnit, 5, 1, 12), readings: size(input.readingPages, 1, 0, 4), glossary: input.glossary !== false } : null;
    const r = await drafts.create(a.scope, { request, sources, level: ['school', 'intro', 'advanced'].includes(input.level) ? input.level : 'intro',
      units: size(input.units, 4, 2, expanded ? 20 : 8), ...(layout ? { layout } : {}), passMark: Math.min(100, Math.max(50, Number(input.passMark) || 70)),
      compact: input.figures !== true, visuals: input.visuals !== false, animations: input.animations === true, images, model: status.model,
      mode: input.mode === 'dynamic' ? 'dynamic' : 'fixed' }, a.guard);
    return locked(r.id, a, () => outline(r.id, a, progress));
  }
  async function open(id, progress = () => {}) {
    const a = await access();
    return locked(id, a, () => outline(id, a, progress));
  }
  async function approve(id, revision, edited, approved = true) {
    const a = await access();
    return locked(id, a, async () => {
      const r = await drafts.read(id, a.scope); a.guard();
      if (r.approved) throw new Error('This outline is already being written; start a new draft to change its structure');
      const checked = checkOutline(edited, r.input.sources, r.input.mode, Boolean(r.input.layout));
      return view(await drafts.update(id, a.scope, revision, v => { v.outline = checked; v.approved = approved === true; v.error = ''; }, a.guard));
    });
  }
  async function resume(id, progress = () => {}) {
    const a = await access();
    return locked(id, a, async () => {
      let r = await drafts.read(id, a.scope); a.guard();
      // Deterministic course id is the installation receipt: a crash after add cannot duplicate it.
      const courseId = 'course-' + r.id.slice(0, 32);
      const installed = (await store.list()).find(c => c.id === courseId); a.guard();
      if (installed) return installed;
      if (r.courseId) throw new Error('The course saved from this draft was removed');
      if (!r.approved) throw new Error('Review and approve the outline first');
      const status = await available(); a.guard();
      if (!status.ok) throw new Error(status.reason);
      if (status.compactOnly && !r.input.compact) throw new Error('Resume this figure course with a hosted model, or start a compact course');
      const guard = await connection({ ...a, dynamic: r.input.mode === 'dynamic', expanded: Boolean(r.input.layout) });
      const save = async change => { guard(); r = await drafts.update(id, a.scope, r.revision, change, guard); };
      const { checkCourse, checkGlossary } = await import('../../renderer/js/courseFormat.js');
      const units = [];
      for (const [u, wanted] of r.outline.units.entries()) {
        const items = [];
        let glossary;
        for (const job of courseJobs(wanted, u)) {
          guard();
          const reference = job.kind === 'reading' || job.kind === 'glossary';
          const mine = wanted.sources.length ? r.input.sources.filter(s => wanted.sources.includes(s.name)) : r.input.sources;
          const sources = !r.jobs[job.key] || reference && !r.jobs[job.key].reviewed
            ? sourceContext(mine, [wanted.title, job.title, job.aim].join(' '), r.input.compact || reference ? 5000 : 12000) : [];
          if (!r.jobs[job.key]) {
            const args = { course: { title: r.outline.title }, unit: wanted, lesson: job.lesson, page: job.page,
              memory: continuity(r, u, job.key), level: r.input.level, compact: reference || r.input.compact, sources };
            if (r.input.layout) args.expanded = true;
            if (!args.compact) args.catalog = (await import('../../renderer/js/courseFigureKinds.js')).catalogText();
            let repair = r.repairs?.[job.key];
            for (let attempt = 0; attempt < 3; attempt++) {
              guard(); progress(`${attempt ? 'Correcting' : 'Writing'} ${job.title} · ${Object.keys(r.jobs).length} parts saved`);
              // A Dynamic course's parts AI teaches get their stable design instead of a written text.
              const taught = (job.lesson ? job.lesson.approach : wanted.practiceApproach) === 'dynamic';
              const op = reference ? `courses.${job.kind}` : job.lesson ? (taught ? 'courses.dynamicLesson' : 'courses.lesson') : (taught ? 'courses.dynamicPractice' : 'courses.practice');
              const reply = await engine.request(op, { ...args, ...(repair ? { repair } : {}) }, LONG); guard();
              let item = withoutIds(reply.item), entries, faults = [], dropped = 0, duplicates = 0;
              if (job.kind === 'glossary') {
                try {
                  entries = checkGlossary(reply.glossary);
                  if (entries.length < 3) faults.push('A generated glossary needs at least three terms');
                } catch (e) { faults.push(e.message); }
              } else if (!item || item.kind !== job.kind) faults.push(`Return a ${job.kind} activity`);
              else {
                item.title = job.title;
                duplicates = distinctChoices(item);
                const unit = { title: wanted.title, items: [item] };
                dropped = keepTrueQuotes(unit, squash(sources.map(s => s.text).join('\n')));
                faults = await unitFaults(unit, u); guard();
                if (job.kind === 'reading' && Array.isArray(item.sections) && item.sections.length < 3) faults.push('A generated reading needs at least three sections');
                if (!reference && r.input.compact && JSON.stringify(item).includes('"figure"')) faults.push('Compact activities cannot contain figures');
              }
              if (!faults.length) {
                await save(v => {
                  v.jobs[job.key] = { ...(job.kind === 'glossary' ? { glossary: entries } : { item: { ...item, id: job.key } }), model: status.model,
                    sources: sources.map(({ text, ...s }) => s) };
                  v.error = '';
                  if (v.repairs) delete v.repairs[job.key];
                  if (dropped) v.notes.push(`${dropped} unverified quotation(s) removed from “${item.title}”.`);
                  if (duplicates) v.notes.push(`${duplicates} repeated choice(s) collapsed in “${item.title}”; answer text preserved.`);
                });
                break;
              }
              if (attempt === 2) throw new Error(`“${job.title}” still needs correction: ${faults[0]}. Resume to retry this part.`);
              repair = { reply: reply.reply, faults };
            }
          }
          if (reference && !r.jobs[job.key].reviewed) {
            progress(`Reviewing ${job.title}`);
            const part = r.jobs[job.key];
            const reply = await engine.request('courses.reviewText', { compact: true, level: r.input.level, kind: job.kind,
              title: job.title, aim: job.aim, content: part.glossary || part.item.sections, sources }, LONG); guard();
            if (!['pass', 'revise', 'uncertain'].includes(reply?.verdict) || !Array.isArray(reply.issues) || reply.issues.length > 6
              || reply.issues.some(issue => typeof issue !== 'string' || !issue.trim() || issue.length > 300)
              || (reply.verdict !== 'pass' && !reply.issues.length)) throw new Error('The reading review did not return a usable verdict; resume to retry');
            if (reply.verdict === 'revise') {
              await save(v => {
                (v.repairs ||= {})[job.key] = { reply: JSON.stringify(part.item ? { item: part.item } : { glossary: part.glossary }), faults: reply.issues };
                delete v.jobs[job.key];
              });
              throw new Error(`“${job.title}” needs correction: ${reply.issues[0]}. Resume to rewrite this part.`);
            }
            await save(v => { v.jobs[job.key].reviewed = reply; });
          }
          if (job.kind === 'glossary') { glossary = r.jobs[job.key].glossary; continue; }
          if (job.lesson && r.input.visuals && r.jobs[job.key].item.approach !== 'dynamic') await writeVisuals({ get: () => r, save, key: job.key,
            lesson: job.lesson, wanted, guard, engine, progress });
          const item = structuredClone(r.jobs[job.key].item), visuals = visualValues(r.jobs[job.key]);
          if (visuals.length && item.steps) item.steps.splice(1, 0, ...visuals.map(visual => ({ type: 'visual', visual })));
          items.push(item);
        }
        units.push({ id: `u${u + 1}`, title: wanted.title, summary: wanted.summary, items, ...(glossary ? { glossary } : {}) });
      }
      let course = checkCourse({ ...r.outline, id: courseId, units, status: 'draft', passMark: r.input.passMark, mode: r.input.mode || 'fixed',
        author: `Written with ${[...new Set(Object.values(r.jobs).map(j => j.model))].join(', ').slice(0, 100)}`,
        sources: r.input.sources.map(s => ({ name: s.name, fingerprint: digest(s.text), ...(s.revision ? { revision: s.revision } : {}) })) });
      const notes = [...r.notes];
      try {
        course = await reviewCourse({ engine, course, progress, notes, batchSize: status.compactOnly ? 1 : 6, strict: true, guard,
          contextFor: (questions, figures) => sourceContext(r.input.sources, [...questions.map(q => q.prompt), ...figures.map(f => `${f.figure.title} ${f.figure.purpose || ''}`)].join(' ').slice(0, 1500), 4000),
          reviewed: r.reviews, saveReview: async (key, reply) => save(v => { v.reviews[key] = reply; }) });
      } catch (e) {
        if (e.activityId && r.jobs[e.activityId]) await save(v => {
          (v.repairs ||= {})[e.activityId] = e.repair; delete v.jobs[e.activityId];
          for (const [key, batch] of Object.entries(v.reviews)) if (batch.answers?.some(a => e.disputed?.includes(a.id))
            || batch.figures?.some(f => e.disputedFigures?.includes(f.id))) delete v.reviews[key];
        });
        throw e;
      }
      for (const [i, unit] of r.outline.units.entries()) for (const job of courseJobs(unit, i)) {
        const review = r.jobs[job.key]?.reviewed;
        if (review?.verdict === 'uncertain') notes.push(`Check “${job.title}” during human review. ${review.issues.join(' ')}`);
      }
      const noteLimit = course.version === 4 ? 128 : 12;
      guard();
      course.notes = (notes.length > noteLimit
        ? [`${notes.length - noteLimit + 1} additional authoring notes are retained in the private draft.`, ...notes.slice(-(noteLimit - 1))]
        : notes).map(n => String(n).slice(0, course.version === 4 ? 2200 : 400));
      course.status = 'draft';
      const result = await store.add(course, guard); guard();
      await save(v => { v.courseId = result.id; v.status = 'saved'; v.error = ''; });
      return result;
    });
  }
  return { available, prepare, open, approve, resume,
    async list() { const a = await access(), rows = await drafts.list(a.scope, active); a.guard(); return rows; },
    async remove(id) { const a = await access(); if (active.has(id)) throw new Error('Wait for this draft to stop'); a.guard(); await drafts.remove(id, a.scope); },
    // Compatibility for callers which already requested a complete course; the wizard uses review first.
    async write(input, progress) { let r = await prepare(input, progress); r = await approve(r.id, r.revision, r.outline); return resume(r.id, progress); },
  };
}
module.exports = { courseStudio, distinctChoices };
