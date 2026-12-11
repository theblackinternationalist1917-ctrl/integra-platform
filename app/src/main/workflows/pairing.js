'use strict';
const { context, ownership } = require('./commands');
const { personOf } = require('../collab/groups');
const { keys, envelope, seal, open, member, verify } = require('./crypto');
async function transfer(runtime, { workflow, slot, target }, { directUser = false } = {}) {
  if (!directUser) throw new Error('Pairing requires a direct command on a confirmed owner device');
  const actor = context(runtime), state = runtime.head(workflow), recipient = runtime.shared.roster.entry(target);
  const mine = state && ownership(runtime, state.record), key = runtime.storage.local.keys[slot];
  if (!mine?.slots[slot] || mine.slots[slot].person !== actor.person || personOf(recipient || {}) !== actor.person || !key) throw new Error('Only the owner can pair their own admitted devices');
  return { boxes: seal(envelope(runtime.shared, 'pairing', { workflow, slot, target, key }), [target]) };
}
async function accept(runtime, value, { directUser = false } = {}) {
  if (!directUser) throw new Error('Pairing requires a direct user command');
  const actor = context(runtime), inner = open(value.boxes, runtime.shared.device);
  if (!inner || inner.target !== actor.device || inner.vault !== runtime.shared.id || inner.policy !== runtime.shared.permissions.hash
    || member(inner, runtime.shared) !== actor.person) throw new Error('Invalid owner device pairing');
  const state = runtime.head(inner.workflow), mine = state && ownership(runtime, state.record);
  const grant = state?.grants.find(g => g.slot === inner.slot && g.publicKey === inner.key.publicKey);
  if (!grant || mine.slots[inner.slot]?.person !== actor.person || grant.publicKey !== inner.key.publicKey) throw new Error('Pairing responsibility was revoked');
  const probe = { probe: 'integra/workflow-pairing/v1' };
  const signature = keys.sign(Buffer.from(JSON.stringify(probe)), Buffer.from(inner.key.secretKey, 'hex'));
  if (!keys.verify(signature, Buffer.from(JSON.stringify(probe)), Buffer.from(grant.publicKey, 'hex'))) throw new Error('Invalid paired signing key');
  runtime.storage.local.keys[inner.slot] = inner.key; await runtime.storage.saveLocal(); return { paired: true };
}
module.exports = { transfer, accept };
