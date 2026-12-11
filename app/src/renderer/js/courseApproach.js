/*
 * Converting a course between Fixed and Dynamic, when its owner decides to — without AI and
 * without losing what was written. Courses are made for their own kind; this is the way across.
 *
 *   Fixed → Dynamic   every written lesson and set stays as it is; the course gains Dynamic study
 *                     (a private record, the quick check), and any lesson can then be taught by AI
 *   Dynamic → Fixed   each part AI teaches becomes a written one from its stable components: ideas
 *                     and examples become readings, media go with their idea, checks follow it, a
 *                     practice bank becomes the set. Written prompts have no Fixed form — nothing
 *                     offline can assess them — so they are left out, and counted
 *
 * `toDynamic` turns one written lesson or set into a part AI teaches, inside a Dynamic course.
 */

export function toDynamic(item) {
  if (item.kind === 'reading') throw new Error('Reading pages are written reference material');
  if (item.approach === 'dynamic') return { item, dropped: 0 };
  if (item.kind === 'practice') {
    const bank = item.questions.filter((q) => q.type === 'choice' || q.type === 'numeric');
    if (bank.length < 2) throw new Error('A set AI teaches needs at least two choice or number questions');
    return { item: { id: item.id, kind: 'practice', approach: 'dynamic', title: item.title, aim: item.aim || item.title, bank,
      written: [], count: Math.min(5, bank.length), ...(item.objectives ? { objectives: item.objectives } : {}) }, dropped: item.questions.length - bank.length };
  }
  const ideas = [], checks = [];
  let dropped = 0;
  const idea = (text) => ideas.push({ id: `${item.id}-i${ideas.length + 1}`.slice(0, 40), text, example: '', media: [] });
  for (const s of item.steps) {
    if (s.type === 'read') idea(s.body);
    else if (['figure', 'visual', 'quote'].includes(s.type)) {
      if (!ideas.length) idea(item.title);
      if (ideas.at(-1).media.length < 3) ideas.at(-1).media.push(s); else dropped += 1;
    } else if (s.type === 'check') {
      if (s.question.type === 'choice' || s.question.type === 'numeric') checks.push(ideas.length ? { ...s.question, idea: ideas.at(-1).id } : s.question);
      else dropped += 1;
    }
  }
  if (!ideas.length) idea(item.title);
  if (!checks.length) throw new Error('A lesson AI teaches needs at least one choice or number check');
  return { item: { id: item.id, kind: 'lesson', approach: 'dynamic', title: item.title, minutes: Math.max(item.minutes, 8),
    aim: item.aim || item.title, ideas: ideas.slice(0, 8), checks, misconceptions: item.misconceptions || [], notes: '',
    ...(item.objectives ? { objectives: item.objectives } : {}) }, dropped: dropped + Math.max(0, ideas.length - 8) };
}

export function toFixed(item) {
  if (item.approach !== 'dynamic') return { item, dropped: 0 };
  const keep = { ...(item.objectives ? { objectives: item.objectives } : {}), aim: item.aim };
  if (item.kind === 'practice') {
    return { item: { id: item.id, kind: 'practice', title: item.title, ...keep, questions: item.bank.slice(0, 20) },
      dropped: item.written.length + Math.max(0, item.bank.length - 20) };
  }
  const steps = [];
  for (const idea of item.ideas) {
    steps.push({ type: 'read', body: idea.text });
    if (idea.example) steps.push({ type: 'read', body: `**Example.** ${idea.example}` });
    steps.push(...idea.media);
    for (const q of item.checks.filter((c) => c.idea === idea.id)) steps.push({ type: 'check', question: q });
  }
  for (const q of item.checks.filter((c) => !c.idea || !item.ideas.some((i) => i.id === c.idea))) steps.push({ type: 'check', question: q });
  return { item: { id: item.id, kind: 'lesson', title: item.title, minutes: item.minutes, ...keep,
    ...(item.misconceptions.length ? { misconceptions: item.misconceptions } : {}), steps: steps.slice(0, 30) }, dropped: Math.max(0, steps.length - 30) };
}

/** The whole course converted; `dropped` counts what has no form in the other kind. */
export function convertCourse(course, to) {
  if (course.mode === to) return { course, dropped: 0 };
  let dropped = 0;
  const units = course.units.map((u) => ({ ...u, items: u.items.map((item) => {
    if (to === 'dynamic') return item;
    const out = toFixed(item); dropped += out.dropped; return out.item;
  }) }));
  return { course: { ...course, mode: to, units }, dropped };
}
