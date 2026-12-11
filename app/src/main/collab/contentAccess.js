'use strict';
const path = require('node:path');
const { writePrivateJson } = require('./privateFile');
const recovery = require('./discontinuity');
const MESSAGE = 'This vault needs to reconnect. Your local work is preserved while a common version is restored.';
function access(shared) {
  if (!shared) return { blocked: false };
  if (shared.disabled === 'removed') return { blocked: true, kind: 'removed', reason: 'You were removed from this shared vault', canRepair: false };
  const verdict = recovery.diagnose(shared);
  const incident = shared.incident;
  if (shared.recoveryRecord && shared.continuation > (shared.accessAcknowledged || 0)
    && shared.continuation > (shared.verifiedAccessCont || 0)) shared.recoveryHeld = true;
  if (verdict.verified || (incident?.state === 'open' && incident.verified)) shared.recoveryHeld = true;
  const coordinator = Boolean(shared.adminSecretKey && shared.permissions?.isCreator);
  const ready = shared.permissions?.ready && !shared.permissions.busy && !shared.permissions.conflicted;
  const creator = shared.permissions?.roles?.creator;
  const link = [...(shared.peers || [])].some(p => p.authed && !p.closed && p.device === creator
    && p.cont === shared.continuation && p.policy?.ready);
  if (shared.recoveryHeld && !verdict.verified && ready && shared.continuation > (incident?.cont || 0)
    && (coordinator || link)) {
    shared.recoveryHeld = false;
    shared.verifiedAccessCont = shared.continuation;
    if (shared.continuation > (shared.accessAcknowledged || 0) && !shared.acknowledgingAccess) {
      const cont = shared.continuation;
      shared.acknowledgingAccess = writePrivateJson(path.join(recovery.recoveryDir(shared), 'access.json'), { cont })
        .then(() => { shared.accessAcknowledged = cont; })
        .catch(e => { shared.recoveryHeld = true; shared.verifiedAccessCont = 0; shared.emit('problem', e); })
        .finally(() => { shared.acknowledgingAccess = null; shared.emit('permission'); });
    }
    // Persist the verified reunion so subsequent healthy offline use stays healthy after restart.
    if (incident?.state === 'open' && !shared.resolvingAccess) {
      shared.resolvingAccess = recovery.resolveIncident(shared, { by: creator })
        .catch(e => { shared.recoveryHeld = true; shared.emit('problem', e); })
        .finally(() => { shared.resolvingAccess = null; shared.emit('permission'); });
    }
  }
  return { blocked: Boolean(shared.recoveryHeld), kind: verdict.kind, reason: shared.recoveryHeld ? MESSAGE : '',
    connectedTransport: [...(shared.peers || [])].some(p => !p.closed && (p.authed || p.continuationPending)),
    copyCount: shared.recoveryCopies?.size || 0, canRepair: coordinator, continuation: shared.continuation, verified: verdict.verified };
}
function assertAccess(shared) {
  const state = access(shared);
  if (state.blocked) throw new Error(state.reason);
}
function forRoot(service, root) {
  if (!root) return { blocked: false };
  for (const { shared } of service.open.values()) {
    const rel = path.relative(shared.root, root);
    if (rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))) return access(shared);
  }
  return { blocked: false };
}
module.exports = { access, assertAccess, forRoot, MESSAGE };
