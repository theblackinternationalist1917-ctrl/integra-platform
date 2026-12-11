'use strict';
/*
 * The Everyone scope (plan 03 §5.4, plan 06 §5.8): the whole shared vault as one scope with a content key of its own,
 * held by every member, sealed per device in the same `areaKeys` map as a folder area's. The policy's `everyone` field
 * (areas.js) says which epoch is current and the check value of each epoch's key. A new epoch starts whenever a member is
 * removed, so a removed device is given nothing new; old epochs stay readable to the devices that held them.
 *
 * Like an area, the key is sealed to the devices in the index first, then the policy that names it is signed, so no
 * member ever holds a policy whose key nobody has.
 */
const areas = require('./areas');

const members = (shared) => shared.roster.list();
const ctxOf = areas.sharedContext;

/** Seals a fresh key for the scope's next epoch to this device and every member, then signs the policy that names it. */
async function advance(shared) {
  if (!shared.permissions.isAdmin()) throw new Error('Only administrators can change the vault key');
  const next = areas.nextEveryone(shared.permissions);
  try {
    const policy = { areas: shared.permissions.areas, everyone: next.everyone };
    areas.giveKey(shared.docs.index, areas.everyoneArea(policy), next.key, { device: shared.device, members: members(shared), ctx: ctxOf(shared, policy) });
  } finally { next.key.fill(0); }
  await shared.changePermissions({ everyone: next.everyone });
  return next.everyone.epoch;
}

/** Makes the scope when the vault has none. Returns whether it did. */
async function ensure(shared) {
  if (shared.permissions.everyone) return false;
  await advance(shared);
  return true;
}

module.exports = { advance, ensure };
