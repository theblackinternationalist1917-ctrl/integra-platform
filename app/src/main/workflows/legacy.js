'use strict';
const { hash } = require('./crypto');
const portableMaterials = list => (list || []).filter(m => typeof m.path === 'string' && !/^(\/|[A-Za-z]:[\\/])/.test(m.path))
  .map((m, n) => ({ id: m.id || `material_${n}`, title: m.name || m.path, reference: m.path }));
function shell(source, vault, type = 'goal', id = source.id) {
  return { schema: 1, id, vault, group: null, parentGroup: null, type, revision: 0, title: source.title || 'Untitled', items: [], requirements: [],
    mode: type === 'curriculum' ? 'fixed' : null, objectives: [], overview: source.overview || { kind: 'inline', content: source.summary || '', note: null },
    ...(source.board ? { board: structuredClone(source.board) } : {}),
    created: String(source.created || ''), updated: String(source.updated || source.created || '') };
}
// Original JSON is always retained in the encrypted archive. These are content mappings for
// future consumers, never new grades or completion declarations inferred from old statuses.
function convert(sources, vault) {
  const targets = [], mappings = [];
  for (const s of sources) {
    const source = s.content, original = hash(s), plan = shell(source, vault, s.kind === 'course' ? 'curriculum' : 'goal');
    if (s.kind === 'plan') {
      const walk = (nodes, parent = null) => {
        for (const n of nodes || []) {
          const i = { id: n.id, title: n.title || 'Untitled', detail: n.detail || '', parent,
            ...(['frame', 'milestone'].includes(n.kind) ? { kind: n.kind } : {}), ...(n.due ? { due: n.due } : {}),
            dependencies: [], contribution: 'group', policy: 'any', materials: portableMaterials(n.materials) };
          plan.items.push(i);
          if (n.kind === 'problems') {
            const id = `legacy_${source.id}_${n.id}`, course = shell({ ...source, title: n.title }, vault, 'curriculum', id);
            const questions = [...(n.set?.problems || n.set?.questions || []), ...(n.spare?.problems || []), ...(n.attempts || []).flatMap(a => a.problems || [])];
            const local = questions.length ? questions.every(q => ['choice', 'numeric'].includes(q.type || q.kind)) : source.offline === true || source.mode === 'offline';
            course.mode = local ? 'fixed' : 'dynamic';
            course.items = [{ ...i, parent: null, policy: 'participants', materials: [...i.materials] }]; targets.push(course);
            i.materials.push({ id: `curriculum_${n.id}`, title: n.title || 'Practice', reference: `curriculum:${id}` });
            mappings.push({ source: source.id, item: n.id, target: id, kind: 'problem-set', archive: original, playerRequired: true });
          }
          walk(n.children, n.id);
        }
      };
      walk(source.children);
    } else if (s.kind === 'course') {
      // Keep every lesson/set/figure and answer key intact in the archive; v1 foundations
      // deliberately do not reinterpret an unsupported assessment as an ordinary lesson.
      for (const [n, unit] of (source.units || []).entries()) {
        const parent = unit.id || `unit_${n}`;
        plan.items.push({ id: parent, title: unit.title || 'Unit', detail: unit.summary || '', parent: null,
          dependencies: [], contribution: 'group', policy: 'participants', materials: [] });
        for (const [k, lesson] of (unit.items || []).entries()) plan.items.push({ id: lesson.id || `item_${n}_${k}`,
          title: lesson.title || 'Lesson', detail: '', parent, dependencies: [], contribution: 'group', policy: 'participants', materials: [] });
      }
    } else throw new Error('Unsupported legacy source type');
    targets.push(plan); mappings.push({ source: source.id, target: plan.id, kind: s.kind, archive: original, playerRequired: s.kind === 'course' });
  }
  return { targets, mappings };
}
module.exports = { convert };
