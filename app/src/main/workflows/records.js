'use strict';
const { hash, verify, admin, packet, HASH } = require('./crypto');
const { checkCredential } = require('../collab/admission');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function scope(runtime, raw, historical) {
  packet(raw);
  if (raw.vault !== runtime.shared.id) throw new Error('Cross-vault workflow data');
  if (!historical && (raw.policy !== runtime.shared.permissions.hash || runtime.shared.permissions.locked)) throw new Error('Workflow policy changed; recover offline work before retrying');
}
function grantScope(plan, grant) {
  if (grant.workflow !== plan.id || grant.vault !== plan.vault) throw new Error('Grant outside its workflow');
  const i = plan.items.find(i => i.id === grant.item);
  if (!i) throw new Error('Grant outside its task');
  if (i.policy === 'individual') {
    if (grant.requirement !== `individual_${i.id}` || grant.revision !== 1) throw new Error('Invalid individual grant');
    if (i.responsibility && grant.slot !== i.responsibility) throw new Error('Invalid individual responsibility');
  } else {
    const r = plan.requirements.find(r => r.id === grant.requirement && r.revision === grant.revision);
    const w = r?.work.find(w => w.item === grant.item);
    if (!w || (i.policy !== 'any' && !w.slots.some(s => s.id === grant.slot && s.state === 'required'))) throw new Error('Obsolete requirement grant');
  }
}
function validateManifest(runtime, raw, historical) {
  runtime.domain.exact(raw, ['v', 'kind', 'vault', 'policy', 'author', 'cred', 'plan', 'previous', 'grants', 'boxes', 'operationId', 'signature']);
  admin(raw, runtime.shared, historical); runtime.domain.workflow(raw.plan);
  if (raw.plan.vault !== raw.vault) throw new Error('Cross-vault plan');
  runtime.domain.unique(raw.previous, v => v, 256);
  const previous = raw.previous.map(h => runtime.manifests.get(h));
  if (previous.some(p => !p)) return false;
  if (previous.some(p => p.plan.id !== raw.plan.id)) throw new Error('Cross-workflow revision');
  const expected = previous.length ? Math.max(...previous.map(p => p.plan.revision)) + 1 : 0;
  if (raw.plan.revision !== expected) throw new Error('Invalid workflow revision');
  for (const p of previous) for (const r of raw.plan.requirements) {
    const old = p.plan.requirements.find(o => o.id === r.id);
    if (old && (r.revision < old.revision || (r.revision === old.revision && !same(r, old)))) throw new Error('Requirement changes need a new revision');
  }
  runtime.domain.unique(raw.grants, g => hash(g), 10000);
  const slots = new Set();
  const responsibility = g => `${g.workflow}:${g.item}:${g.requirement}:${g.slot}`;
  const credentials = new Map([...runtime.grants.values()].map(g => [g.publicKey, responsibility(g)]));
  for (const g of raw.grants) {
    runtime.domain.exact(g, ['v', 'kind', 'vault', 'policy', 'author', 'cred', 'workflow', 'item', 'requirement', 'revision', 'slot', 'publicKey', 'epoch', 'groupEpoch', 'signature']);
    if (g.kind !== 'grant' || g.v !== 1 || !HASH.test(g.publicKey) || g.policy !== raw.policy) throw new Error('Invalid workflow grant');
    runtime.domain.revision(g.epoch); if (g.groupEpoch !== null) runtime.domain.revision(g.groupEpoch);
    if ((raw.plan.group === null) !== (g.groupEpoch === null)) throw new Error('Invalid group-scoped grant');
    runtime.domain.id(g.slot); runtime.domain.id(g.requirement); runtime.domain.revision(g.revision);
    if (credentials.has(g.publicKey) && credentials.get(g.publicKey) !== responsibility(g)) throw new Error('Responsibility credentials cannot be reused across tasks');
    credentials.set(g.publicKey, responsibility(g));
    admin(g, runtime.shared, historical); grantScope(raw.plan, g);
    const key = `${g.requirement}:${g.revision}:${g.item}:${g.slot}`;
    if (slots.has(key)) throw new Error('Duplicate responsibility grant'); slots.add(key);
  }
  if (!Array.isArray(raw.boxes) || raw.boxes.length > 10000 || raw.boxes.some(b => typeof b !== 'string')) throw new Error('Invalid ownership envelopes');
  return true;
}
function validateReceipt(runtime, raw, historical) {
  runtime.domain.exact(raw, ['v', 'kind', 'vault', 'policy', 'event', 'signature']);
  const e = runtime.domain.completion(raw.event), g = runtime.grants.get(e.grant);
  if (!g) return false;
  if (raw.signature !== e.signature) throw new Error('Invalid receipt envelope');
  verify(e, g.publicKey);
  if (e.vault !== raw.vault || e.workflow !== g.workflow || e.item !== g.item || e.slot !== g.slot
    || e.requirement !== g.requirement || e.revision !== g.revision) throw new Error('Receipt outside its grant');
  const state = runtime.head(g.workflow);
  if (!historical) {
    if (!state || state.conflict || !state.grants.some(v => hash(v) === e.grant) || g.policy !== raw.policy) throw new Error('Revoked or obsolete completion grant');
    const group = state.record.plan.group && require('../collab/groups').readGroups(runtime.shared.docs.index).find(v => v.id === state.record.plan.group);
    if (group?.home?.archived) throw new Error('Group is archived');
    if (state.record.plan.group && (!group || g.groupEpoch > group.epoch)) return false;
    if (g.epoch !== runtime.shared.epoch || g.groupEpoch !== (group ? group.epoch : null)) throw new Error('Workflow membership changed; responsibility must be reauthorized');
    grantScope(state.record.plan, g);
  }
  const existing = runtime.events.get(e.id);
  if (existing && !same(existing, e)) throw new Error('Completion identity collision');
  const target = state?.record.plan.items.find(i => i.id === e.item);
  for (const p of e.parents) {
    const parent = runtime.events.get(p);
    if (!parent) return false;
    if (parent.workflow !== e.workflow || parent.requirement !== e.requirement || parent.revision !== e.revision
      || parent.item !== e.item || (target?.policy !== 'any' && parent.slot !== e.slot)) throw new Error('Cross-responsibility causal predecessor');
  }
  if (e.parents.includes(e.id)) throw new Error('Causal cycle');
  return true;
}
function validateGrant(runtime, g, historical) {
  runtime.domain.exact(g, ['v', 'kind', 'vault', 'policy', 'author', 'cred', 'workflow', 'item', 'requirement', 'revision',
    'slot', 'publicKey', 'epoch', 'groupEpoch', 'basis', 'request', 'signature']);
  admin(g, runtime.shared, historical);
  if (!HASH.test(g.basis) || !HASH.test(g.publicKey)) throw new Error('Invalid responsibility grant');
  runtime.domain.id(g.slot); runtime.domain.id(g.request); runtime.domain.id(g.requirement); runtime.domain.revision(g.revision);
  runtime.domain.revision(g.epoch); if (g.groupEpoch !== null) runtime.domain.revision(g.groupEpoch);
  const basis = runtime.manifests.get(g.basis); if (!basis) return false;
  grantScope(basis.plan, g);
  if ((basis.plan.group === null) !== (g.groupEpoch === null)) throw new Error('Invalid group-scoped grant');
  for (const old of runtime.grants.values()) if (old.publicKey === g.publicKey
    && (old.workflow !== g.workflow || old.item !== g.item || old.requirement !== g.requirement || old.slot !== g.slot))
    throw new Error('Responsibility credentials cannot be reused across tasks');
  return true;
}
function acceptRecord(runtime, raw, { historical = false } = {}) {
  scope(runtime, raw, historical);
  if (raw.kind === 'manifest') return validateManifest(runtime, raw, historical);
  if (raw.kind === 'grant') return validateGrant(runtime, raw, historical);
  if (raw.kind === 'receipt') return validateReceipt(runtime, raw, historical);
  if (raw.kind === 'content') {
    runtime.domain.exact(raw, ['v', 'kind', 'vault', 'policy', 'author', 'cred', 'workflow', 'sequence', 'course', 'signature']);
    admin(raw, runtime.shared, historical); runtime.domain.id(raw.workflow); runtime.domain.revision(raw.sequence);
    // Checked again on every device; content from an older Integra may lack newer optional fields.
    const course = runtime.domain.checkCourse(structuredClone(raw.course));
    // Content waits for the curriculum it teaches; its lessons and practice are that curriculum's work.
    const state = runtime.head(raw.workflow);
    if (!state) return false;
    const plan = state.record.plan, items = new Set(course.units.flatMap(u => u.items.map(i => i.id)));
    if (plan.type !== 'curriculum' || plan.mode !== course.mode) throw new Error('Shared course content must match its curriculum’s mode');
    if (plan.items.some(i => i.contribution === 'group' && !items.has(i.id))) throw new Error('Shared course content does not match its curriculum');
    return true;
  }
  if (raw.kind === 'request') {
    runtime.domain.exact(raw, ['v', 'kind', 'vault', 'policy', 'id', 'boxes']);
    runtime.domain.id(raw.id);
    if (!Array.isArray(raw.boxes) || raw.boxes.length > 64 || raw.boxes.some(b => typeof b !== 'string')) throw new Error('Invalid workflow request');
    return true; // Inner member signature is checked after decryption, never published.
  }
  if (raw.kind === 'checkpoint' || raw.kind === 'fence') {
    runtime.domain.exact(raw, ['v', 'kind', 'vault', 'policy', 'author', 'cred', 'version', 'accepted', 'generation', 'sources', 'sequence', 'previous', 'signature']);
    admin(raw, runtime.shared, historical);
    const cred = checkCredential(raw.cred, { vaultId: raw.vault, adminPublicKey: runtime.shared.adminPublicKey, device: Buffer.from(raw.author, 'hex'), grantSet: runtime.shared.grantSet, vouch: runtime.shared.vouch });
    if (raw.kind === 'checkpoint' && !cred?.creator) throw new Error('Only the vault creator can upgrade shared workflows');
    if (raw.version !== 1 || !Array.isArray(raw.accepted) || raw.accepted.length > 100000 || raw.accepted.some(h => !HASH.test(h))) throw new Error('Incompatible workflow checkpoint');
    runtime.domain.revision(raw.sequence); runtime.domain.unique(raw.previous, v => v, 16);
    if (raw.previous.some(h => !HASH.test(h))) throw new Error('Invalid checkpoint predecessor');
    for (const h of raw.previous) {
      const p = runtime.storage.data.records[h];
      if (p && (p.kind !== 'checkpoint' || p.sequence >= raw.sequence)) throw new Error('Invalid checkpoint sequence');
    }
    if (!Array.isArray(raw.sources) || raw.sources.length > 10000) throw new Error('Invalid workflow checkpoint sources');
    for (const s of raw.sources) {
      runtime.domain.exact(s, ['kind', 'id', 'hash']); runtime.domain.id(s.id);
      if (!['plan', 'course'].includes(s.kind) || !HASH.test(s.hash)) throw new Error('Invalid workflow source checkpoint');
    }
    runtime.domain.id(raw.generation); return true;
  }
  throw new Error('Unknown workflow record');
}
module.exports = { acceptRecord, grantScope };
