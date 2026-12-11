'use strict';
/*
 * Locking the app and shared vaults (plan 06 §5.8). Locking reopens each shared vault that has the Everyone scope as a
 * relay (sealedServing.js): the old object — its documents, its content keys, its folder bridge — is closed and a new one
 * comes up that holds none. Unlocking reopens it with everything. Vaults without the scope are left running as they were.
 * The swarm membership, device key and admission credential are the same in both, so peers see the computer come back
 * at once and keep syncing through the change.
 */
const { dispose, runVault } = require('./serviceLifecycle');

/** Sets whether the app is locked and brings every affected vault to match. Returns the ids it reopened. */
async function setContentLocked(service, on) {
  on = Boolean(on);
  if (service.contentLocked === on) return [];
  service.contentLocked = on;
  const done = [];
  for (const [id, live] of [...service.open]) {
    if (service.closing) break;
    if (!live.shared.permissions?.everyone) continue;
    try {
      await runVault(service, id, async () => { if (service.open.get(id) === live) { service.open.delete(id); await dispose(live); } }, 'reopen');
      await service.resume(id);
      done.push(id);
    } catch (error) { service.emit('problem', id, error); }
  }
  return done;
}

module.exports = { setContentLocked, dispose };
