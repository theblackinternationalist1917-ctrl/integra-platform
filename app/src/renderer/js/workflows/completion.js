import { assert, completion, workflow } from './contracts.js';

// Evaluate a causal DAG, not timestamps. Same-value concurrent heads agree; contradictory
// heads require a new declaration that acknowledges every head. Arrival order is irrelevant.
export function declaration(events) {
  const byId = new Map(events.map(e => [e.id, e]));
  assert(byId.size === events.length, 'Duplicate event identity');
  const pending = new Map(events.map(e => [e.id, e.parents.length])), children = new Map(events.map(e => [e.id, []]));
  const ancestors = new Set();
  for (const e of events) for (const p of e.parents) {
    assert(byId.has(p), 'Missing causal predecessor'); children.get(p).push(e.id); ancestors.add(p);
  }
  const queue = events.filter(e => !e.parents.length).map(e => e.id);
  for (let cursor = 0; cursor < queue.length; cursor++) for (const child of children.get(queue[cursor])) {
    pending.set(child, pending.get(child) - 1); if (!pending.get(child)) queue.push(child);
  }
  assert(queue.length === events.length, 'Causal cycle');
  const heads = events.filter(e => !ancestors.has(e.id)).sort((a, b) => a.id.localeCompare(b.id));
  const values = new Set(heads.map(e => e.value));
  return { heads: heads.map(e => e.id), state: values.size > 1 ? 'conflict' : heads[0]?.value === 'complete' ? 'complete' : 'incomplete' };
}
export function completionState(plan, events) {
  events.forEach(completion);
  const phases = {}, work = {};
  for (const r of plan.requirements) {
    const states = r.work.map(w => {
      const item = plan.items.find(i => i.id === w.item);
      const relevant = events.filter(e => e.workflow === plan.id && e.vault === plan.vault && e.requirement === r.id
        && e.revision === r.revision && e.item === w.item);
      const slots = Object.fromEntries(w.slots.map(s => [s.id, s.state === 'excused' ? { state: 'excused', heads: [] }
        : declaration(relevant.filter(e => e.slot === s.id))]));
      // For unassigned outcomes all authorized declarations share a causal register.
      const outcome = item.policy === 'any' ? declaration(relevant) : null;
      const complete = outcome ? outcome.state === 'complete' : Object.values(slots).every(s => ['complete', 'excused'].includes(s.state));
      const result = { complete, slots, ...(outcome ? { outcome } : {}) };
      work[`${r.id}:${w.item}`] = result; return complete;
    });
    if (r.scope !== 'task') phases[r.id] = { revision: r.revision, ready: states.length > 0 && states.every(Boolean) };
  }
  return { phases, work };
}
// Explicitly no assessment input, tree traversal or dependency traversal in progression.
export function portable(plan, { overviewContent } = {}) {
  workflow(plan);
  const copy = structuredClone(plan);
  if (copy.overview.kind === 'note') {
    assert(typeof overviewContent === 'string', 'Resolve the Overview note before exporting portable content');
    copy.overview = { kind: 'inline', content: overviewContent, note: null };
  }
  copy.vault = 'import'; copy.group = null; copy.parentGroup = null; copy.revision = 0;
  delete copy.archived;
  copy.requirements = []; // Importing content never imports obligations or authority.
  for (const i of copy.items) { delete i.responsibility; if (i.policy !== 'individual') i.policy = copy.type === 'curriculum' ? 'participants' : 'any'; }
  return copy;
}
export function imported(plan, { vault, id = plan.id }) {
  const copy = portable(plan); copy.vault = vault; copy.id = id; return workflow(copy);
}
