'use strict';
/*
 * Removing a person from a shared vault, on the creator's computer (members.js says what the
 * signed key change holds). Kept apart from service.js, which calls it.
 */
const keys = require('./keys');
const { runVault } = require('./serviceLifecycle');
const { makeRotation, encodeRotation, readRotation, rotationId, keyIdentity } = require('./members');
const { clearAdministrators } = require('./servicePermissions');
const { moveOn, finishPending, finalize } = require('./rotationService');
const { branches } = require('./rotationState');
const grantIssue = require('./grantIssue');

/**
 * Remove a person (the creator's device, or an administrator's device the creator gave the `administer` power):
 * their invite is revoked, so every device that
 * joined with it is refused, and a new key goes to everyone else, sealed to each device the
 * creator's Mac has seen admitted and signed. The removed devices get nothing new.
 */
function removeMember(service, id, device) {
  return runVault(service, id, () => remove(service, id, device));
}
async function remove(service, id, device) {
  await finishPending(service, id);
  const live = service.open.get(id);
  if (live) require('./handover').assertIdle(live.shared);
  const secret = await service.secrets.vault(id);
  if (!live || !secret) throw new Error('This vault is not running on this computer');
  if (live.shared.authorityConflict) throw new Error('Repair the conflicting key changes with Resync now before removing members');
  const me = live.device.publicKey.toString('hex');
  // Without the creator's key, this device may remove people only through a live `administer` grant in the creator's list.
  const manager = !secret.adminSecretKey;
  if (manager && !grantIssue.has(live.shared, me, 'administer')) throw new Error('Only the person who created the vault, or an administrator they chose, can remove members');
  if (!/^[0-9a-f]{64}$/.test(device) || device === me) throw new Error('Choose another member to remove');
  if (live.shared.roster.removed.has(device)) return { removed: [device], epoch: secret.epoch };
  const target = live.shared.roster.entry(device);
  if (!target) throw new Error('That member is not in this vault');
  if (target.creator) throw new Error('The vault’s creator cannot be removed');
  const going = service.sameInvite(id, device).map((m) => m.device);
  if (manager && going.some((d) => live.shared.permissions.isAdmin(d) || grantIssue.has(live.shared, d, 'administer'))) throw new Error('Only the vault’s creator can remove an administrator');
  if (!manager) await clearAdministrators(service, id, going); // revoke delegated authority before distributing the key change
  const result = await rotate(service, id, secret, going, [target.ticket], manager ? live.device : null);
  // The vault-wide content key changes with the people who hold it: whoever was removed is given nothing new.
  const after = service.open.get(id)?.shared;
  if (after?.permissions.everyone) await require('./everyoneScope').advance(after).catch((e) => after.emit('problem', e));

  return { removed: going, epoch: result.epoch };
}

async function rotate(service, id, secret, going = [], revokedTickets = [], manager = null) {
  const live = service.open.get(id), shared = live.shared, { roster } = shared;
  const known = branches(shared);
  const removed = [...new Set([...roster.removed, ...known.flatMap(p => p.record.removed), ...going])];
  const tickets = [...new Set([...roster.tickets, ...known.flatMap(p => p.record.tickets), ...revokedTickets].filter(Boolean))];
  const me = live.device.publicKey.toString('hex');
  const keep = [me, ...roster.list().filter(m => !removed.includes(m.device) && !tickets.includes(m.ticket)).map(m => m.device)];
  const key = keys.newVaultKey(), epoch = Math.max(secret.epoch, shared.epoch, ...known.map(p => p.record.epoch)) + 1;
  const predecessor = shared.rotation && shared.rotation.record.epoch === shared.epoch
    ? rotationId(shared.rotation) : keyIdentity(shared.epoch, shared.key);
  const ancestors = [...new Set([keyIdentity(shared.epoch, shared.key), ...known.flatMap(p => [rotationId(p), ...(p.record.ancestors || [])])])];
  const rotation = makeRotation({ vaultId: id, epoch, key, removed, tickets, keep,
    predecessor, ancestors, adminSecretKey: manager ? manager.secretKey : secret.adminSecretKey, by: manager ? manager.publicKey.toString('hex') : null });
  const parsed = readRotation(encodeRotation(rotation), shared.adminPublicKey, id, require('./delegation').authority(shared));
  // Both durable stores precede notification. A failure leaves an intent that the
  // next operation or startup completes before signing another key change.
  await shared.saveRotation(parsed);
  await service.secrets.setVault(id, { ...secret, key, epoch,
    previous: [...(secret.previous || []), { epoch: secret.epoch, key: secret.key }] });
  shared.broadcastRotation(parsed);
  await new Promise(resolve => setTimeout(resolve, 400));
  await moveOn(service, id, { key, epoch, parsed });
  await finalize(service, id, parsed);
  return { epoch };
}
async function repairConflict(service, id) {
  const live = service.open.get(id), secret = await service.secrets.vault(id);
  if (!live?.shared.authorityConflict) return;
  if (!secret?.adminSecretKey) throw new Error('The vault creator must repair conflicting key changes');
  await rotate(service, id, secret);
}
module.exports = { removeMember, repairConflict };
