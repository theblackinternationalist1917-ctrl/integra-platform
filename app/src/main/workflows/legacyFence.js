'use strict';
// Upgraded plans are immutable through the old CRDT schema, including whole-index saves.
// Other legacy plans, files and reminders retain their original validation and behavior.
function validate(shared, before, after) {
  const runtime = shared.workflows;
  const checkpoints = runtime?.storage ? Object.values(runtime.storage.data.records).filter(r => r.kind === 'checkpoint') : [runtime?.checkpoint].filter(Boolean);
  const sources = checkpoints.flatMap(r => r.sources).filter(s => s.kind === 'plan');
  if (!sources.length) return;
  const selected = new Set(sources.map(s => s.id));
  const entries = doc => [...(doc.share.has('plans') ? doc.getMap('plans') : [])]
    .filter(([key]) => selected.has(key.split(':')[1])).sort(([a], [b]) => a.localeCompare(b));
  if (JSON.stringify(entries(before)) !== JSON.stringify(entries(after))) throw new Error('Upgraded plans must use the workflow API');
}
module.exports = { validate };
