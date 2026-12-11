'use strict';
// The outline is human editable, so validate it just as strictly as model output.
// A Dynamic outline says, per lesson and per practice set, whether it is written or taught by AI.
function text(v, n, label, required = false) {
  if (typeof v !== 'string' || v.length > n || (required && !v.trim())) throw new Error(`${label} needs ${required ? '1' : '0'}–${n} characters`);
  return v.trim();
}

function checkUnitOutline(u, i, sources, mode, expanded) {
  const taught = (v) => (mode === 'dynamic' && v !== 'fixed' ? 'dynamic' : 'fixed');
  const names = new Set(sources.map(s => s.name));
  const maxLessons = expanded ? 12 : 3;
  if (!u || !Array.isArray(u.lessons) || !u.lessons.length || u.lessons.length > maxLessons) throw new Error(`Unit ${i + 1} needs 1–${maxLessons} lessons`);
  if (!Array.isArray(u.sources || []) || (u.sources || []).some(s => !names.has(s))) throw new Error(`Unit ${i + 1} names an unknown source`);
  const readings = u.readings ?? [];
  if (expanded && (!Array.isArray(readings) || readings.length > 4)) throw new Error(`Unit ${i + 1} can have up to 4 reading pages`);
  return { title: text(u.title, 120, 'Unit title', true), summary: text(u.summary || '', 400, 'Unit summary'),
    lessons: u.lessons.map(l => ({ title: text(l?.title, 120, 'Lesson title', true), aim: text(l?.aim, 300, 'Learning aim', true), approach: taught(l?.approach) })),
    ...(expanded ? { glossary: u.glossary === true, readings: readings.map(p => {
      if (!Number.isInteger(p?.before) || p.before < 0 || p.before >= u.lessons.length) throw new Error('A reading page must be placed before one of the unit’s lessons');
      return { title: text(p.title, 120, 'Reading page title', true), aim: text(p.aim, 300, 'Reading page focus', true), before: p.before };
    }) } : {}),
    practice: text(u.practice, 120, 'Practice title', true), practiceApproach: taught(u.practiceApproach), sources: [...new Set(u.sources || [])] };
}

function checkOutline(raw, sources, mode = 'fixed', expanded = false) {
  const maxUnits = expanded ? 20 : 9;
  if (!raw || !Array.isArray(raw.units) || raw.units.length < 2 || raw.units.length > maxUnits) throw new Error(`An outline needs 2–${maxUnits} units`);
  return { title: text(raw.title, 120, 'Course title', true), summary: text(raw.summary || '', 600, 'Summary'),
    subject: text(raw.subject || '', 80, 'Subject'), level: text(raw.level || '', 80, 'Level'),
    units: raw.units.map((u, i) => checkUnitOutline(u, i, sources, mode, expanded)) };
}
function courseJobs(unit, index) {
  const base = `u${index + 1}`;
  const readings = (unit.readings || []).map((page, i) => ({ key: `${base}-r${i + 1}`, kind: 'reading', page, title: page.title, aim: page.aim }));
  const jobs = unit.lessons.flatMap((lesson, i) => [...readings.filter(job => job.page.before === i),
    { key: `${base}-l${i + 1}`, kind: 'lesson', lesson, title: lesson.title, aim: lesson.aim }]);
  jobs.push({ key: `${base}-p1`, kind: 'practice', title: unit.practice, aim: unit.summary });
  if (unit.glossary) jobs.push({ key: `${base}-g1`, kind: 'glossary', title: `${unit.title} glossary`, aim: unit.summary });
  return jobs;
}

module.exports = { checkOutline, checkUnitOutline, courseJobs };
