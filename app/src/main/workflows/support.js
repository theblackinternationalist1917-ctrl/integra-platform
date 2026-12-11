'use strict';
// Private coordination uses the existing anonymous sealed-request transport. No text or
// person identifier enters manifests, public cards, notifications or portable packages.
const c = require('./crypto');
const { context, people, conflict } = require('./commands');
const { personOf } = require('../collab/groups');
function entries(runtime, workflow) {
  const actor = context(runtime), requests = [], resolved = new Set();
  for (const raw of Object.values(runtime.storage.data.records)) {
    if (raw.kind !== 'request') continue;
    const inner = c.open(raw.boxes, runtime.shared.device);
    if (!inner || inner.vault !== raw.vault || inner.id !== raw.id || inner.policy !== raw.policy) continue;
    if (!['help', 'helpResolution'].includes(inner.content?.action)) continue;
    let person; try { person = c.member(inner, runtime.shared); } catch { continue; }
    const value = inner.content;
    if (value.workflow !== workflow) continue;
    if (value.action === 'helpResolution') {
      if (runtime.shared.permissions.isAdmin(inner.author)) resolved.add(value.request);
    } else if ((actor.admin || person === actor.person) && ['help', 'clarification', 'reassignment', 'correction'].includes(value.reason)
      && typeof value.message === 'string' && value.message.length <= 4000) {
      requests.push({ id: inner.id, item: value.item, person, reason: value.reason, message: value.message });
    }
  }
  return requests.map(r => ({ ...r, resolved: resolved.has(r.id) }));
}
async function submit(runtime, input, guard = () => {}) {
  runtime.domain.exact(input, ['operationId', 'workflow', 'expectedRevision', 'item', 'reason', 'message'], ['resolve']);
  runtime.domain.id(input.operationId); runtime.domain.id(input.workflow); runtime.domain.id(input.item);
  runtime.domain.text(input.message, 4000);
  if (input.resolve !== undefined) runtime.domain.id(input.resolve);
  else if (!input.message.trim()) throw new Error('Explain what you need in the private request');
  if (!['help', 'clarification', 'reassignment', 'correction'].includes(input.reason)) throw new Error('Choose a request type');
  return runtime.storage.serial(() => runtime.storage.operation(input, async () => {
    guard(); const actor = context(runtime), state = runtime.head(input.workflow);
    if (!state || state.conflict || state.record.plan.revision !== input.expectedRevision) conflict('Plan changed; reload before sending');
    if (!people(runtime, state.record.plan).includes(actor.person) && !actor.admin) throw new Error('Not a member of this workflow group');
    if (!state.record.plan.items.some(i => i.id === input.item)) throw new Error('Choose an existing task');
    const id = c.hash({ workflowSupport: input.operationId });
    const content = { action: 'help', workflow: input.workflow, item: input.item, reason: input.reason, message: input.message };
    let responsible = actor.person;
    if (input.resolve) {
      if (!actor.admin) throw new Error('Only administrators can resolve requests');
      const prior = entries(runtime, input.workflow).find(r => r.id === input.resolve && r.item === input.item);
      if (!prior) throw new Error('Request unavailable');
      responsible = prior.person; content.action = 'helpResolution'; content.request = prior.id;
    }
    const recipients = runtime.shared.roster.list().filter(m => runtime.shared.permissions.isAdmin(m.device) || personOf(m) === responsible).map(m => m.device);
    const inner = c.envelope(runtime.shared, 'request', { id, content });
    const raw = { v: 1, kind: 'request', vault: runtime.shared.id, policy: runtime.shared.permissions.hash, id, boxes: c.seal(inner, recipients) };
    guard(); const result = await runtime.ingest(raw, { local: true, guard });
    if (result.rejected) throw new Error(result.reason);
    return { saved: true, id };
  }));
}
module.exports = { entries, submit };
