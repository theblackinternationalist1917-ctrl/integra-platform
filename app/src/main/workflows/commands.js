'use strict';
const crypto = require('node:crypto');
const { envelope, hash, seal, open, member } = require('./crypto');
const { personOf, readGroups } = require('../collab/groups');
const { reconcile } = require('./reconcile');
const uid = () => crypto.randomBytes(16).toString('hex');
function conflict(message = 'Workflow changed; inspect it before retrying') {
  const e = new Error(message); e.code = 'WORKFLOW_CONFLICT'; throw e;
}
function context(runtime) {
  const s = runtime.shared, device = s.device.publicKey.toString('hex');
  if (s.stopping || s.authorityConflict || !s.permissions.ready || s.permissions.locked || !s.roster.entry(device) || s.roster.isRevoked(device)) throw new Error('Workflow membership or policy is unavailable');
  return { device, person: personOf(s.roster.entry(device)), admin: s.permissions.isAdmin(device) };
}
function people(runtime, plan) {
  const all = [...new Set(runtime.shared.roster.list().map(personOf).filter(Boolean))];
  if (!plan.group) return all;
  const g = readGroups(runtime.shared.docs.index).find(g => g.id === plan.group);
  if (!g) throw new Error('Workflow group is unavailable');
  if (g.home?.archived) throw new Error('This group is archived; restore it before changing work');
  return all.filter(p => g.people.includes(p));
}
function ownership(runtime, record) {
  const data = open(record.boxes, runtime.shared.device);
  if (!data && record.boxes.length && runtime.shared.permissions.isAdmin()) throw new Error('Ownership records require reauthorization to this administrator device');
  return data || { slots: {}, extensions: {}, nominations: [] };
}
function ownershipBoxes(runtime, plan, mine) {
  const out = [], s = runtime.shared;
  for (const m of s.roster.list()) {
    const admin = s.permissions.isAdmin(m.device), person = personOf(m);
    const data = admin ? mine : { slots: Object.fromEntries(Object.entries(mine.slots).filter(([, v]) => v.person === person)),
      extensions: Object.fromEntries(Object.entries(mine.extensions).filter(([, p]) => p === person)), nominations: mine.nominations.filter(n => n.person === person) };
    if (admin || Object.keys(data.slots).length || Object.keys(data.extensions).length || data.nominations.length) out.push(...seal(data, [m.device]));
  }
  return out;
}
async function publish(runtime, plan, previous, grants, privateData, operationId) {
  plan.updated = new Date().toISOString(); runtime.domain.workflow(plan);
  const record = envelope(runtime.shared, 'manifest', { plan, previous, grants,
    boxes: ownershipBoxes(runtime, plan, privateData), operationId });
  const accepted = await runtime.ingest(record, { local: true });
  if (accepted.rejected) throw new Error(accepted.reason);
  return { id: plan.id, revision: plan.revision, record: hash(record) };
}
function standalone(runtime, plan, mine, item) {
  if (item.kind === 'frame' || item.policy !== 'any' || plan.requirements.some(r => r.work.some(w => w.item === item.id))) return;
  const requirement = `task_${item.id}`;
  const revision = nextRequirementRevision(runtime, plan.id, requirement);
  plan.requirements.push({ id: requirement, revision, scope: 'task', work: [{ item: item.id, slots: [] }] });
  for (const person of people(runtime, plan)) mine.slots[uid()] = { person, item: item.id, requirement, revision, state: 'required' };
}
function nextRequirementRevision(runtime, workflow, id) {
  return Math.max(0, ...[...runtime.manifests.values()].filter(r => r.plan.id === workflow).flatMap(r => r.plan.requirements.filter(v => v.id === id).map(v => v.revision))) + 1;
}
function edit(runtime, plan, mine, command, actor) {
  switch (command.action) {
    case 'board': {
      runtime.domain.unique(command.changes, (_, i) => i, 200);
      for (const change of command.changes) {
        if (change.action === 'arrange') {
          if (!actor.admin && !people(runtime, plan).includes(actor.person)) throw new Error('Not a member of this workflow group');
          runtime.domain.exact(change, ['action', 'board']);
          plan.board = structuredClone(runtime.domain.board(change.board, new Set(plan.items.map(i => i.id))));
        } else {
          if (!['edit', 'upsertItem', 'removeItem'].includes(change.action)) throw new Error('Unsupported board content change');
          runtime.domain.exact(change, ['action'], change.action === 'edit' ? ['patch'] : ['item']);
          edit(runtime, plan, mine, change, actor);
        }
      }
      if (plan.board) {
        const ids = new Set(plan.items.map(i => i.id));
        plan.board.positions = Object.fromEntries(Object.entries(plan.board.positions).filter(([id]) => ids.has(id)));
        plan.board.links = plan.board.links.filter(l => ids.has(l.from) && ids.has(l.to));
      }
      break;
    }
    case 'edit': {
      if (!actor.admin) throw new Error('Only administrators can edit shared direction');
      runtime.domain.exact(command.patch, [], ['title', 'mode', 'objectives', 'overview', 'parentGroup', 'archived']);
      Object.assign(plan, structuredClone(command.patch)); break;
    }
    case 'upsertItem': {
      const i = runtime.domain.item(structuredClone(command.item)), old = plan.items.find(v => v.id === i.id);
      if (i.contribution === 'individual' && !old && !people(runtime, plan).includes(actor.person)) throw new Error('Join the group before creating a personal extension');
      if (i.policy === 'individual' && old?.responsibility && i.responsibility && i.responsibility !== old.responsibility) throw new Error('Responsibility controls are assigned by the host');
      if (i.policy === 'individual' && old?.responsibility) i.responsibility = old.responsibility;
      if (!actor.admin && (i.contribution !== 'individual' || (old && mine.extensions[i.id] !== actor.person))) throw new Error('Members can edit only their own individual extensions');
      if (!actor.admin && old && (i.parent !== old.parent || i.policy !== old.policy)) throw new Error('Only administrators can move responsibilities');
      if (old && (old.policy !== i.policy || old.contribution !== i.contribution)
        && plan.requirements.some(r => r.scope !== 'task' && r.work.some(w => w.item === i.id))) throw new Error('Revise requirements before changing contribution policy');
      if (old && (old.policy !== i.policy || old.kind !== i.kind && (old.kind === 'frame' || i.kind === 'frame'))) {
        plan.requirements = plan.requirements.filter(r => !(r.scope === 'task' && r.work.some(w => w.item === i.id)));
        for (const [k, s] of Object.entries(mine.slots)) if (s.item === i.id) delete mine.slots[k];
        if (i.contribution === 'group') delete mine.extensions[i.id];
      }
      if (old) plan.items[plan.items.indexOf(old)] = i; else plan.items.push(i);
      if (i.contribution === 'individual' && !mine.extensions[i.id]) mine.extensions[i.id] = actor.person;
      if (i.contribution === 'individual' && !Object.values(mine.slots).some(s => s.item === i.id)) {
        i.responsibility = uid();
        mine.slots[i.responsibility] = { person: mine.extensions[i.id], item: i.id, requirement: `individual_${i.id}`, revision: 1, state: 'required' };
      }
      standalone(runtime, plan, mine, i);
      break;
    }
    case 'removeItem': {
      const i = plan.items.find(i => i.id === command.item);
      if (!i || (!actor.admin && mine.extensions[i.id] !== actor.person)) throw new Error('Only the owner or an administrator can remove an extension');
      if (plan.items.some(v => v.parent === i.id) || plan.requirements.some(r => r.scope !== 'task' && r.work.some(w => w.item === i.id)))
        throw new Error('Move child work and revise phase requirements before removing this task');
      plan.items = plan.items.filter(v => v.id !== i.id);
      for (const v of plan.items) v.dependencies = v.dependencies.filter(d => d !== i.id);
      plan.requirements = plan.requirements.filter(r => !(r.scope === 'task' && r.work.some(w => w.item === i.id)));
      for (const [k, s] of Object.entries(mine.slots)) if (s.item === i.id) delete mine.slots[k];
      delete mine.extensions[i.id]; mine.nominations = mine.nominations.filter(n => n.item !== i.id); break;
    }
    case 'nominate': {
      if (!people(runtime, plan).includes(actor.person)) throw new Error('Join the group before nominating yourself');
      const i = plan.items.find(i => i.id === command.item);
      if (!i || i.contribution !== 'group') throw new Error('Choose group work to nominate yourself for');
      if (!mine.nominations.some(n => n.item === i.id && n.person === actor.person)) mine.nominations.push({ item: i.id, person: actor.person });
      if (i.policy === 'any') for (const r of plan.requirements) if (r.work.some(w => w.item === i.id)
        && !Object.values(mine.slots).some(s => s.item === i.id && s.requirement === r.id && s.person === actor.person)) {
        mine.slots[uid()] = { person: actor.person, item: i.id, requirement: r.id, revision: r.revision, state: 'required' };
      }
      break;
    }
    case 'configureResponsibility': {
      if (!actor.admin) throw new Error('Only administrators can assign, promote or excuse work');
      const input = command.requirement;
      runtime.domain.exact(input, ['item', 'policy', 'people', 'excused']);
      if (!['any', 'assigned', 'participants'].includes(input.policy)) throw new Error('Choose a shared completion policy');
      const item = plan.items.find(i => i.id === input.item);
      if (!item || item.kind === 'frame') throw new Error('Choose actionable work');
      if (plan.requirements.some(r => r.scope !== 'task' && r.work.some(w => w.item === item.id))) throw new Error('Revise the shared phase before changing its task responsibilities');
      const old = plan.requirements.find(r => r.work.some(w => w.item === item.id));
      if (command.expectedRequirementRevision !== (old?.revision || 0)) conflict('Requirement revision changed');
      // Promotion changes the contract, never converts an individual declaration into a shared one.
      plan.requirements = plan.requirements.filter(r => !r.work.some(w => w.item === item.id));
      for (const [id, slot] of Object.entries(mine.slots)) if (slot.item === item.id) delete mine.slots[id];
      delete mine.extensions[item.id]; delete item.responsibility;
      item.contribution = 'group'; item.policy = input.policy;
      edit(runtime, plan, mine, { action: 'publishRequirements', expectedRequirementRevision: 0,
        requirement: { id: `task_${item.id}`, scope: 'task', work: [{ item: item.id, people: input.people, excused: input.excused }] } }, actor);
      break;
    }
    case 'publishRequirements': {
      if (!actor.admin) throw new Error('Only administrators can publish requirements or exemptions');
      const input = command.requirement; runtime.domain.exact(input, ['id', 'work'], ['scope']);
      if (input.scope !== undefined && !['task', 'phase'].includes(input.scope)) throw new Error('Invalid requirement scope');
      runtime.domain.id(input.id);
      const old = plan.requirements.find(r => r.id === input.id);
      if (command.expectedRequirementRevision !== (old?.revision || 0)) conflict('Requirement revision changed');
      const detached = (old?.work || []).filter(w => !input.work.some(next => next.item === w.item)).map(w => ({ item: w.item,
        people: Object.values(mine.slots).filter(s => s.requirement === old.id && s.item === w.item).map(s => s.person),
        excused: Object.values(mine.slots).filter(s => s.requirement === old.id && s.item === w.item && s.state === 'excused').map(s => s.person) }));
      const r = { id: input.id, revision: nextRequirementRevision(runtime, plan.id, input.id), work: [], ...(input.scope ? { scope: input.scope } : {}) }, members = people(runtime, plan);
      const adopted = plan.requirements.filter(r => r.scope === 'task' && input.work.some(w => r.work.some(v => v.item === w.item)));
      plan.requirements = plan.requirements.filter(r => !adopted.includes(r));
      for (const [k, v] of Object.entries(mine.slots)) if (adopted.some(r => r.id === v.requirement)) delete mine.slots[k];
      // Old declarations remain in the journal; new revisions never fabricate signatures.
      for (const [k, v] of Object.entries(mine.slots)) if (v.requirement === r.id) delete mine.slots[k];
      runtime.domain.unique(input.work, w => w.item);
      for (const w of input.work) {
        runtime.domain.exact(w, ['item'], ['people', 'excused']);
        const i = plan.items.find(i => i.id === w.item);
        if (!i || i.contribution !== 'group') throw new Error('Only group work can gate a shared phase');
        let required = i.policy === 'participants' || i.policy === 'any' ? members : w.people;
        runtime.domain.unique(required); if (!required.every(p => members.includes(p))) throw new Error('Requirements must name current group members');
        if (!required.length && i.policy !== 'any') throw new Error('Choose at least one responsible person');
        const excused = w.excused || []; runtime.domain.unique(excused);
        if (excused.some(p => !required.includes(p)) || (i.policy === 'any' && excused.length)) throw new Error('Invalid exemption');
        const slots = [];
        for (const person of required) {
          const slot = uid(), state = excused.includes(person) ? 'excused' : 'required';
          mine.slots[slot] = { person, item: i.id, requirement: r.id, revision: r.revision, state };
          if (i.policy !== 'any') slots.push({ id: slot, state });
        }
        r.work.push({ item: i.id, slots });
      }
      if (old && !adopted.includes(old)) plan.requirements[plan.requirements.indexOf(old)] = r; else plan.requirements.push(r);
      for (const work of detached) if (!plan.requirements.some(r => r.work.some(w => w.item === work.item))) {
        const task = plan.items.find(i => i.id === work.item);
        if (task.policy === 'any') standalone(runtime, plan, mine, task);
        else edit(runtime, plan, mine, { action: 'publishRequirements', expectedRequirementRevision: 0,
          requirement: { id: `task_${task.id}`, scope: 'task', work: [work] } }, actor);
      }
      break;
    }
    case 'refreshPolicy': if (!actor.admin) throw new Error('Only administrators can reauthorize workflow requirements'); break;
    default: throw new Error('Unknown workflow command');
  }
}
async function apply(runtime, command, actor = context(runtime)) {
  if (!actor.admin) {
    if (!['upsertItem', 'removeItem', 'nominate', 'board'].includes(command.action)) throw new Error('Only administrators can establish shared direction');
    const current = runtime.head(command.workflow);
    if (!current || current.conflict || command.expectedRevision !== current.record.plan.revision) conflict();
    if (!people(runtime, current.record.plan).includes(actor.person)) throw new Error('Not a member of this workflow group');
    const preview = structuredClone(current.record.plan);
    edit(runtime, preview, ownership(runtime, current.record), command, actor); runtime.domain.workflow(preview);
    return request(runtime, { action: 'command', command });
  }
  if (command.action === 'import') command = { ...command, action: 'create',
    plan: runtime.domain.imported(runtime.domain.workflow(command.plan), { vault: runtime.shared.id }) };
  if (command.action === 'reconcile') return reconcile(runtime, command, { conflict, ownership, publish, uid });
  if (command.action === 'create') {
    people(runtime, command.plan);
    if (command.expectedRevision !== null) conflict();
    const plan = runtime.domain.workflow(structuredClone(command.plan));
    if (runtime.head(plan.id) || plan.revision !== 0 || plan.vault !== runtime.shared.id || plan.requirements.length) conflict();
    const mine = { slots: {}, extensions: {}, nominations: [] };
    for (const i of plan.items) if (i.contribution === 'individual') {
      mine.extensions[i.id] = actor.person;
      i.responsibility = uid();
      mine.slots[i.responsibility] = { person: actor.person, item: i.id, requirement: `individual_${i.id}`, revision: 1, state: 'required' };
    }
    for (const i of plan.items) standalone(runtime, plan, mine, i);
    return publish(runtime, plan, [], [], mine, command.operationId);
  }
  const state = runtime.head(command.workflow);
  if (!state || state.conflict || state.record.plan.revision !== command.expectedRevision) conflict();
  const old = state.record, plan = structuredClone(old.plan), mine = ownership(runtime, old);
  // A host cannot safely rewrite an ownership envelope it cannot decrypt.
  if (!runtime.shared.permissions.isAdmin() && actor.admin) throw new Error('Administrative device required');
  people(runtime, plan);
  edit(runtime, plan, mine, command, actor); plan.revision++;
  return publish(runtime, plan, state.heads, [], mine, command.operationId);
}
async function request(runtime, content) {
  const s = runtime.shared, recipients = s.roster.list().filter(m => s.permissions.isAdmin(m.device)).map(m => m.device);
  if (!recipients.length) throw new Error('No administrator is provisioned for this workflow');
  const id = content.command?.operationId || content.id || uid();
  for (const [op, p] of Object.entries(runtime.storage.local.pending)) if (runtime.processed.has(op)
    || (p.action === 'provision' && runtime.head(p.workflow)?.grants.some(g => g.slot === p.slot && g.publicKey === p.publicKey))) delete runtime.storage.local.pending[op];
  if (Object.keys(runtime.storage.local.pending).length >= 2000) throw new Error('Private coordination capacity reached; recover pending work first');
  runtime.storage.local.pending[id] = structuredClone(content); await runtime.storage.saveLocal();
  const inner = envelope(s, 'request', { id, content });
  const record = { v: 1, kind: 'request', vault: s.id, policy: s.permissions.hash, id, boxes: seal(inner, recipients) };
  const accepted = await runtime.ingest(record, { local: true });
  if (accepted.rejected) throw new Error(accepted.reason);
  return { pending: true, request: id, reason: 'Awaiting administrator authorization' };
}
async function processRequest(runtime, raw) {
  if (!runtime.shared.permissions.isAdmin() || runtime.shared.permissions.locked) return;
  const inner = open(raw.boxes, runtime.shared.device);
  if (!inner || inner.vault !== raw.vault || inner.policy !== raw.policy || inner.id !== raw.id) return;
  const person = member(inner, runtime.shared), content = inner.content;
  if (content.action === 'help' || content.action === 'helpResolution') return { deferred: true };
  const direction = runtime.head(content.workflow || content.command?.workflow);
  // One published administrator processes automatic approvals. Otherwise two online
  // admins approving the same request would manufacture concurrent workflow revisions.
  // Another admin can explicitly take over with refreshPolicy; completed grants need no admin.
  if (!direction || direction.conflict || direction.record.author !== runtime.shared.device.publicKey.toString('hex')) return { deferred: true };
  if (content.action === 'command') {
    const c = content.command;
    if (!['upsertItem', 'removeItem', 'nominate', 'board'].includes(c.action)) throw new Error('Members cannot issue administrative commands');
    if (c.operationId !== raw.id) throw new Error('Invalid workflow request identity');
    const state = runtime.head(c.workflow);
    if (!state || state.conflict || state.record.plan.revision !== c.expectedRevision) conflict();
    const plan = structuredClone(state.record.plan), mine = ownership(runtime, state.record);
    if (!people(runtime, plan).includes(person)) throw new Error('Not a member of this workflow group');
    edit(runtime, plan, mine, c, { person, admin: false }); plan.revision++;
    return publish(runtime, plan, state.heads, [], mine, raw.id);
  }
  if (content.action !== 'provision') throw new Error('Invalid provisioning request');
  const state = runtime.head(content.workflow);
  if (!state || state.conflict) return;
  const mine = ownership(runtime, state.record), slot = mine.slots[content.slot];
  if (!slot || slot.person !== person || slot.state !== 'required' || !people(runtime, state.record.plan).includes(person)) throw new Error('Not responsible for this task');
  if (state.grants.some(g => g.slot === content.slot)) return;
  if (!/^[0-9a-f]{64}$/.test(content.publicKey)) throw new Error('Invalid responsibility public key');
  const g = envelope(runtime.shared, 'grant', { workflow: content.workflow, item: slot.item, requirement: slot.requirement,
    revision: slot.revision, slot: content.slot, publicKey: content.publicKey, epoch: runtime.shared.epoch,
    groupEpoch: state.record.plan.group ? readGroups(runtime.shared.docs.index).find(g => g.id === state.record.plan.group)?.epoch : null,
    basis: state.heads[0], request: raw.id });
  const accepted = await runtime.ingest(g, { local: true }); if (accepted.rejected) throw new Error(accepted.reason);
  return accepted;
}
module.exports = { context, people, ownership, ownershipBoxes, apply, request, processRequest, conflict, uid, publish };
