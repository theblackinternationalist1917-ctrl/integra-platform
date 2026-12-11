import { assert, exact, workflow, unique, id, revision, HASH, CAPABILITIES } from './contracts.js';
function declaration(value) {
  exact(value, ['heads', 'state']); unique(value.heads, v => v, 20000); value.heads.forEach(id);
  assert(['complete', 'incomplete', 'conflict', 'excused'].includes(value.state));
}
// Shape and authorization invariants shared with consumers. The host supplies the authenticated
// viewer; content or a renderer must never supply the viewer used for this check.
export function projection(raw, viewer) {
  exact(raw, ['capabilities', 'plan', 'conflict', 'heads', 'revisions', 'progress', 'private']);
  exact(raw.capabilities, Object.keys(CAPABILITIES));
  assert(Object.entries(CAPABILITIES).every(([k, v]) => raw.capabilities[k] === v)); workflow(raw.plan);
  assert(typeof raw.conflict === 'boolean'); unique(raw.heads, v => v, 256);
  assert(raw.heads.length > 0 && raw.heads.every(h => HASH.test(h)));
  exact(raw.revisions, raw.heads); Object.values(raw.revisions).forEach(revision);
  exact(raw.progress, ['phases', 'work', 'individual']);
  for (const v of Object.values(raw.progress.phases)) {
    exact(v, ['revision', 'ready'], ['conflict']); revision(v.revision); assert(typeof v.ready === 'boolean');
    if (v.conflict !== undefined) assert(typeof v.conflict === 'boolean');
  }
  for (const v of Object.values(raw.progress.work)) {
    exact(v, ['complete', 'slots'], ['outcome']); assert(typeof v.complete === 'boolean');
    for (const [slot, state] of Object.entries(v.slots)) { id(slot); declaration(state); }
    if (v.outcome) declaration(v.outcome);
  }
  for (const [item, v] of Object.entries(raw.progress.individual)) { id(item); declaration(v); }
  exact(raw.private, ['responsibilities', 'extensions', 'nominations', 'coordination', 'learning']);
  unique(raw.private.responsibilities, v => v.id, 10000);
  for (const r of raw.private.responsibilities) {
    exact(r, ['id', 'person', 'item', 'requirement', 'revision', 'state', 'provisioning', 'completion']);
    [r.id, r.item, r.requirement].forEach(id); revision(r.revision);
    assert(typeof r.person === 'string' && (viewer.admin || r.person === viewer.person), 'Unauthorized ownership projection');
    assert(['required', 'excused'].includes(r.state));
    assert(['ready', 'pending', 'paired-device-required'].includes(r.provisioning)); declaration(r.completion);
  }
  for (const [item, person] of Object.entries(raw.private.extensions)) {
    id(item); assert(viewer.admin || person === viewer.person, 'Unauthorized extension ownership');
  }
  assert(Array.isArray(raw.private.nominations) && raw.private.nominations.length <= 10000);
  for (const n of raw.private.nominations) {
    exact(n, ['item', 'person']); id(n.item); assert(viewer.admin || n.person === viewer.person, 'Unauthorized nomination');
  }
  assert(Array.isArray(raw.private.coordination) && raw.private.coordination.length <= 2000);
  for (const c of raw.private.coordination) {
    exact(c, ['operationId', 'action', 'status']); id(c.operationId);
    assert(['command', 'provision'].includes(c.action) && ['pending', 'revision-conflict'].includes(c.status));
  }
  assert(raw.private.learning && typeof raw.private.learning === 'object' && !Array.isArray(raw.private.learning));
  return raw;
}
