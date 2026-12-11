'use strict';
const { hash } = require('./crypto');
async function reconcile(runtime, command, { conflict, ownership, publish, uid }) {
  const state = runtime.head(command.workflow);
  if (!state?.conflict || JSON.stringify(state.heads) !== JSON.stringify([...(command.expectedHeads || [])].sort())
    || !state.heads.includes(command.chooseHead)) conflict('Inspect and explicitly choose among the current workflow heads');
  const branches = state.heads.map(h => runtime.manifests.get(h)), revision = Math.max(...branches.map(r => r.plan.revision));
  if (command.expectedRevision !== revision) conflict();
  const chosen = runtime.manifests.get(command.chooseHead), plan = structuredClone(chosen.plan), mine = ownership(runtime, chosen);
  plan.revision = revision + 1;
  for (const r of plan.requirements) {
    const siblings = branches.flatMap(b => b.plan.requirements.filter(v => v.id === r.id));
    if (siblings.every(v => hash(v) === hash(r))) continue;
    r.revision = Math.max(...siblings.map(v => v.revision)) + 1;
    for (const [oldId, old] of Object.entries({ ...mine.slots })) if (old.requirement === r.id) {
      const nextId = uid(); mine.slots[nextId] = { ...old, revision: r.revision }; delete mine.slots[oldId];
      for (const w of r.work) for (const slot of w.slots) if (slot.id === oldId) slot.id = nextId;
    }
  }
  return publish(runtime, plan, state.heads, [], mine, command.operationId);
}
module.exports = { reconcile };
