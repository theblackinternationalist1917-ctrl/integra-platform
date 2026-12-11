'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { writePrivateJson, readPrivateJson } = require('./privateFile');
const { encodeRotation, readRotation, openRotation, rotationId, keyIdentity, keyCheck } = require('./members');
const LIMIT = 16 * 1024 * 1024;
const file = shared => path.join(shared.dataDir, shared.id, 'rotation-conflict.json');
const message = 'Conflicting vault key changes were detected. Sharing is paused; the creator can use Resync now to repair them.';
const branches = shared => [shared.rotation, ...(shared.authorityConflict || [])].filter(Boolean);
function follows(shared, parsed) {
  const r = parsed.record, known = branches(shared);
  if (r.epoch <= shared.epoch) throw new Error('Vault key changes must advance the epoch');
  if (known.some(p => p.record.removed.some(d => !r.removed.includes(d)) || p.record.tickets.some(t => !r.tickets.includes(t))))
    throw new Error('A key change cannot undo an earlier removal');
  if (r.predecessor) {
    const required = shared.authorityConflict?.length ? shared.authorityConflict.map(rotationId)
      : [shared.rotation?.record.epoch === shared.epoch ? rotationId(shared.rotation) : keyIdentity(shared.epoch, shared.key)];
    if (required.some(h => !r.ancestors.includes(h))) throw new Error('The key change belongs to another vault history');
  } else if (shared.authorityConflict || known.some(p => p.record.predecessor)) throw new Error('The key change does not extend the verified vault history');
}
async function freeze(shared, parsed) {
  const all = [...new Map([...branches(shared), parsed].map(p => [rotationId(p), p])).values()];
  if (all.length > 8) throw new Error('Too many conflicting key histories; retain this vault for recovery');
  shared.authorityConflict = all;
  shared.rotationProblem = message;
  shared.authority.revision++;
  shared.permissions.ready = false;
  await writePrivateJson(file(shared), { branches: all.map(p => encodeRotation(p).toString('base64')) }, LIMIT);
  await shared.bridge?.stop({ flush: false });
  for (const peer of shared.peers) peer.close('conflicting vault key changes');
  shared.emit('problem', new Error(message)); shared.emit('permission');
}
async function loadConflict(shared) {
  const saved = await readPrivateJson(file(shared), 'vault key conflict', LIMIT);
  if (!saved.branches) return;
  if (!Array.isArray(saved.branches) || !saved.branches.length || saved.branches.length > 8) throw new Error('Invalid vault key conflict');
  const all = saved.branches.map(value => readRotation(Buffer.from(value, 'base64'), shared.adminPublicKey, shared.id, require('./delegation').authority(shared)));
  if (shared.rotation?.record.ancestors && all.every(p => shared.rotation.record.ancestors.includes(rotationId(p)))) {
    await fs.rm(file(shared), { force: true }); return;
  }
  shared.authorityConflict = all;
  await freeze(shared, all[0]);
}
async function clearConflict(shared, parsed) {
  if (!shared.authorityConflict) return;
  if (!shared.authorityConflict.every(p => parsed.record.ancestors?.includes(rotationId(p)))) throw new Error('Unresolved vault key conflict');
  await fs.rm(file(shared), { force: true });
  shared.authorityConflict = null; shared.rotationProblem = null;
  shared.runtime.kick();
}
function receive(shared, payload) {
  const parsed = readRotation(payload, shared.adminPublicKey, shared.id, require('./delegation').authority(shared));
  return shared.authority.commit(async () => {
    if (shared.stopping) return;
    if (parsed.record.epoch < shared.epoch) return;
    if (parsed.record.epoch === shared.epoch) {
      if (shared.rotation && rotationId(shared.rotation) !== rotationId(parsed)) await freeze(shared, parsed);
      else if (parsed.record.check !== keyCheck(shared.key)) await freeze(shared, parsed);
      return;
    }
    try { follows(shared, parsed); } catch { await freeze(shared, parsed); return; }
    const me = shared.device.publicKey.toString('hex'), ticket = shared.credential?.t;
    if (parsed.record.removed.includes(me) || (ticket && parsed.record.tickets.includes(ticket))) {
      await shared.saveRotation(parsed);
      shared.authority.revision++;
      shared.rotation = parsed; shared.roster.revoke(parsed.record); shared.disabled = 'removed';
      shared.permissions.ready = false;
      await shared.bridge?.stop({ flush: false });
      for (const peer of shared.peers) peer.close('this device was removed');
      shared.emit('removed'); shared.emit('permission'); return;
    }
    const key = openRotation(parsed, shared.device);
    if (!key) { shared.emit('stale'); return; }
    shared.emit('rotated', { key, epoch: parsed.record.epoch, parsed });
  });
}
function apply(shared, { key, epoch, parsed, persisted = false }) {
  return shared.authority.commit(async () => {
    if (shared.stopping) throw new Error('This shared vault is closing');
    if (epoch === shared.epoch && shared.key.equals(key) && (!shared.rotation || rotationId(shared.rotation) === rotationId(parsed))) return;
    if (epoch !== parsed.record.epoch || keyCheck(key) !== parsed.record.check) throw new Error('Invalid vault key transition');
    follows(shared, parsed);
    if (!persisted) await shared.saveRotation(parsed);
    shared.authority.revision++;
    shared.previousKeys.set(shared.epoch, shared.key);
    shared.key = key; shared.epoch = epoch; shared.rotation = parsed;
    shared.roster.revoke(parsed.record);
    await clearConflict(shared, parsed);
    for (const peer of shared.peers) peer.close('the vault changed key');
  });
}
module.exports = { follows, freeze, loadConflict, receive, apply, branches };
