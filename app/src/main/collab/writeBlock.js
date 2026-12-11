'use strict';
/**
 * Shared guard explaining why this device may not write to a shared vault's index right now, or ''.
 * Kept as a leaf under `collab/` so both domain modules (network.js) and IPC surfaces share one
 * source of truth without upward dependencies.
 */
function writeBlock(shared, lockedReason = 'This shared vault is locked, so it is read only') {
  if (shared.disabled) return 'You are no longer a member of this vault';
  const p = shared.permissions;
  if (!p?.ready || p.busy) return 'Wait a moment — this shared vault is still checking its permissions';
  if (p.locked || p.conflicted) return lockedReason;
  return '';
}

module.exports = { writeBlock };
