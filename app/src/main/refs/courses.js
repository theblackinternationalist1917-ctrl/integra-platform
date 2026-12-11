'use strict';
/*
 * Courses, units and steps (goals/courses.js). `unit/<n>` is the n-th unit and `step/<n>` the n-th
 * lesson or practice set inside it, both counted from 1 as the course page numbers them. Only
 * titles are returned: never an answer key.
 */
function coursesResolver(store) {
  const pick = (course, sub) => {
    const unit = sub.unit ? course.units[Number(sub.unit) - 1] : null;
    if (sub.unit && !unit) return null;
    const item = unit && sub.step ? unit.items[Number(sub.step) - 1] : null;
    return sub.step && (!unit || !item) ? null : { unit, item };
  };
  return {
    async resolve(ref) {
      const course = await store.course(ref.id).catch(() => null);
      if (!course) return { access: 'elsewhere', glyph: 'course' };
      const hit = pick(course, ref.sub);
      if (!hit) return { access: 'missing', glyph: 'course' };
      if (hit.item) return { access: 'ok', glyph: 'step', title: hit.item.title, where: `${course.title} › ${hit.unit.title}`,
        excerpt: { reading: 'Reading page', lesson: 'Lesson', practice: 'Practice' }[hit.item.kind] };
      if (hit.unit) return { access: 'ok', glyph: 'unit', title: hit.unit.title, where: course.title, excerpt: String(hit.unit.summary || '').slice(0, 160) };
      return { access: 'ok', glyph: 'course', title: course.title, where: 'Curriculum', excerpt: String(course.summary || '').slice(0, 160) };
    },
    open: (ref) => ({ view: 'curriculum', args: { course: ref.id, unit: Number(ref.sub.unit) || null, step: Number(ref.sub.step) || null } }),
    async search(query) {
      const q = query.toLowerCase();
      return (await store.list()).filter((c) => !q || c.title.toLowerCase().includes(q))
        .slice(0, 20).map((c) => ({ ref: `integra://open/course/${c.id}`, title: c.title, where: 'Curriculum' }));
    },
  };
}
module.exports = { coursesResolver };
