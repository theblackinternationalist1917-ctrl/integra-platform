'use strict';
// Selection is open-ended; each selected medium becomes its own bounded, resumable job.
const { sourceContext } = require('./courseContext');
const { visualEvidence } = require('./courseVisualEvidence');
const { specialistCheck } = require('./courseVisualValidation');
const LONG = { timeout: 10 * 60000 };
function visualValues(job) {
  return job.visual ? [job.visual.value].filter(Boolean) : Object.values(job.visuals || {}).map(v => v.value).filter(Boolean);
}
async function writeVisuals({ get, save, key, lesson, wanted, guard, engine, progress }) {
  const { visualSpec, VISUAL_KINDS } = await import('../../renderer/js/courseVisualSpec.js');
  const { capabilityCatalog, visualCatalog, animationCatalog } = await import('../../renderer/js/courseVisualCatalog.js'); guard();
  let r = get(), job = r.jobs[key];
  if (job.visual) return; // Existing single-visual checkpoints keep their confirmed output.
  const source = wanted.sources.length ? r.input.sources.filter(s => wanted.sources.includes(s.name)) : r.input.sources;
  const context = { compact: true, aim: lesson.aim,
    lesson: job.item.steps.filter(s => s.type === 'read').map(s => s.body).join('\n').slice(0, 2600),
    sources: sourceContext(source, `${lesson.title} ${lesson.aim}`, 4000) };
  if (!job.visualPlan) {
    progress(`Planning visuals for ${lesson.title}`);
    const reply = await engine.request('courses.visualPlan', { ...context, catalog: capabilityCatalog(r.input.animations), animations: r.input.animations === true,
      course: r.outline.title, request: String(r.input.request || '').slice(0, 1000),
      images: (r.input.images || []).map(({ id, alt }) => ({ id, alt })),
      recent: Object.values(r.jobs).flatMap(visualValues).slice(-6).map(v => v.kind).join(', ') }, LONG); guard();
    const plan = reply.visuals;
    if (!Array.isArray(plan) || plan.length > 3 || plan.some(v => !VISUAL_KINDS.includes(v?.kind) || v.kind === 'animation' && !r.input.animations
      || typeof v.purpose !== 'string' || !v.purpose.trim() || v.purpose.length > 300)) throw new Error('Visual plan is invalid; resume to retry planning');
    await save(v => { v.jobs[key].visualPlan = plan; v.jobs[key].visuals = {}; });
  }
  for (const [index, selected] of get().jobs[key].visualPlan.entries()) {
    if (get().jobs[key].visuals?.[index]) continue;
    r = get();
    const images = (r.input.images || []).filter(image => !Object.values(r.jobs).flatMap(visualValues).some(v => v.data === image.data));
    const args = { ...context, kind: selected.kind, purpose: selected.purpose, animations: r.input.animations === true,
      catalog: selected.kind === 'animation' ? animationCatalog() : visualCatalog(selected.kind),
      sources: sourceContext(source, `${lesson.title} ${lesson.aim} ${selected.purpose}`, 4000),
      images: images.map(({ id, alt }) => ({ id, alt })) };
    let repair;
    for (let attempt = 0; attempt < 3; attempt++) {
      progress(`Drawing ${selected.kind} ${index + 1} of ${get().jobs[key].visualPlan.length} for ${lesson.title}`); guard();
      const reply = await engine.request('courses.visual', { ...args, ...(repair ? { repair } : {}) }, LONG); guard();
      let value = reply.visual;
      try {
        if (value !== null) {
          if (value?.kind !== selected.kind) throw new Error(`Use the selected kind ${selected.kind}, or return null`);
          if (value.kind === 'image') {
            const image = images.find(i => i.id === value.asset);
            if (!image) throw new Error('Choose one of the supplied image ids');
            value = { ...value, data: image.data, attribution: image.attribution };
          }
          value = visualSpec({ ...value, purpose: selected.purpose }); visualEvidence(value, args.sources);
          if (value.kind === 'animation' && !value.caption.trim()) throw new Error('Explain what the learner should notice and how the motion teaches the planned goal in caption');
          await specialistCheck(value); guard();
        }
      } catch (e) {
        if (attempt === 2) {
          await save(v => {
            (v.jobs[key].visuals ||= {})[index] = { value: null, omitted: e.message };
            v.notes.push(`Optional ${selected.kind} for “${lesson.title}” omitted after three invalid replies: ${String(e.message).slice(0, 170)}`);
          }); break;
        }
        repair = { reply: reply.reply, fault: e.message };
        continue;
      }
      await save(v => { (v.jobs[key].visuals ||= {})[index] = { value }; }); break;
    }
  }
}
module.exports = { writeVisuals, visualValues };
