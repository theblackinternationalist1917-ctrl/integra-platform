// Workflow v1 is an IO-free contract. No device identities or learning records belong here.
import { board } from './board.js';
import { ID, HASH, assert, exact, id, revision, text, unique } from './validate.js';
export { ID, HASH, assert, exact, id, revision, text, unique };
export const VERSION = 1;
export const CAPABILITIES = Object.freeze({ version: VERSION, completion: 'causal-declarations-v1',
  privacy: 'viewer-projections-v1', transport: 'workflow-events-v1', migration: 'staged-generations-v1' });
export function item(raw) {
  exact(raw, ['id', 'title', 'detail', 'parent', 'dependencies', 'contribution', 'policy', 'materials'], ['responsibility', 'kind', 'due']);
  if (raw.kind !== undefined) assert(['goal', 'milestone', 'frame'].includes(raw.kind));
  if (raw.due !== undefined) assert(raw.due === null || /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(raw.due));
  if (raw.kind === 'frame') assert(raw.policy === 'any' && raw.contribution === 'group' && !raw.responsibility && !raw.due);
  id(raw.id); assert(raw.id.length <= 64); text(raw.title, 500); text(raw.detail); if (raw.parent !== null) id(raw.parent);
  unique(raw.dependencies); raw.dependencies.forEach(id);
  assert(['group', 'individual'].includes(raw.contribution));
  assert(['any', 'assigned', 'participants', 'individual'].includes(raw.policy));
  assert((raw.contribution === 'individual') === (raw.policy === 'individual'));
  if (raw.responsibility !== undefined) { id(raw.responsibility); assert(raw.policy === 'individual'); }
  unique(raw.materials, v => v.id, 200);
  for (const m of raw.materials) {
    exact(m, ['id', 'title', 'reference']); id(m.id); text(m.title, 500); text(m.reference, 2000);
    assert(!/^(file:|\/|[A-Za-z]:[\\/])/.test(m.reference), 'Local absolute paths are not portable materials');
  }
  return raw;
}
export function requirements(raw, items) {
  exact(raw, ['id', 'revision', 'work'], ['scope']); id(raw.id); revision(raw.revision); assert(raw.revision > 0);
  if (raw.scope !== undefined) assert(['task', 'phase'].includes(raw.scope));
  unique(raw.work, v => v.item);
  for (const w of raw.work) {
    exact(w, ['item', 'slots']); id(w.item);
    const target = items.find(i => i.id === w.item);
    assert(target && target.contribution === 'group', 'Individual extensions cannot gate shared readiness');
    assert(target.kind !== 'frame', 'Organizational frames cannot gate shared readiness');
    unique(w.slots, v => v.id, 500);
    assert(target.policy === 'any' ? w.slots.length === 0 : w.slots.length > 0, 'Required participants must be explicit');
    for (const s of w.slots) {
      exact(s, ['id', 'state']); id(s.id); assert(['required', 'excused'].includes(s.state));
    }
  }
  return raw;
}
export function workflow(raw) {
  exact(raw, ['schema', 'id', 'vault', 'group', 'parentGroup', 'type', 'revision', 'title', 'items', 'requirements',
    'mode', 'objectives', 'overview', 'created', 'updated'], ['board', 'archived']);
  if (raw.archived !== undefined) assert(typeof raw.archived === 'boolean');
  assert(raw.schema === VERSION); id(raw.id); id(raw.vault);
  if (raw.group !== null) id(raw.group);
  if (raw.parentGroup !== null) { id(raw.parentGroup); assert(raw.group && raw.parentGroup !== raw.group); }
  assert(['goal', 'curriculum'].includes(raw.type)); revision(raw.revision); text(raw.title, 500);
  assert(raw.type === 'curriculum' ? ['fixed', 'dynamic'].includes(raw.mode) : raw.mode === null);
  unique(raw.objectives, v => v.id, 200);
  for (const o of raw.objectives) { exact(o, ['id', 'description']); id(o.id); text(o.description); }
  exact(raw.overview, ['kind', 'content', 'note']); text(raw.overview.content, 100000);
  assert(['inline', 'note'].includes(raw.overview.kind));
  if (raw.overview.kind === 'note') { id(raw.overview.note); assert(!raw.overview.content); }
  else assert(raw.overview.note === null);
  text(raw.created, 100); text(raw.updated, 100);
  unique(raw.items, v => v.id); raw.items.forEach(item);
  unique(raw.items.filter(i => i.responsibility), i => i.responsibility);
  const byId = new Map(raw.items.map(i => [i.id, i]));
  if (raw.board !== undefined) board(raw.board, new Set(byId.keys()));
  for (const i of raw.items) {
    assert(i.dependencies.every(d => byId.has(d) && d !== i.id));
    const seen = new Set([i.id]); let p = i.parent;
    while (p !== null) { assert(byId.has(p) && !seen.has(p), 'Invalid containment'); seen.add(p); p = byId.get(p).parent; }
    if (raw.type === 'curriculum' && i.contribution === 'group') assert(i.policy === 'participants');
  }
  unique(raw.requirements, v => v.id, 200); raw.requirements.forEach(r => requirements(r, raw.items));
  return raw;
}
export function completion(raw) {
  exact(raw, ['v', 'id', 'vault', 'workflow', 'item', 'requirement', 'revision', 'slot', 'value', 'parents', 'grant', 'signature']);
  assert(raw.v === VERSION); id(raw.id); id(raw.vault); id(raw.workflow); id(raw.item); id(raw.requirement);
  revision(raw.revision); assert(raw.revision > 0); id(raw.slot);
  assert(['complete', 'retract'].includes(raw.value)); unique(raw.parents, v => v, 20000); raw.parents.forEach(id);
  assert(HASH.test(raw.grant)); assert(/^[0-9a-f]{128}$/.test(raw.signature)); return raw;
}
