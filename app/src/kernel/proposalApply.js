'use strict';
/*
 * Live Kernel Turn & Atomic CapGate Proposal Bridge (`src/kernel/proposalApply.js`).
 *
 * Bridges Integra's live assistant session (`engineIpc.js`) onto the compact 7-tool
 * `IntegraHarness` (`kernel.turn`) with MemAgent context-folding, `buf://` slicing,
 * Zero-Trust `studio_emit` self-repair, and atomic reviewable `ws_propose` ChangeSets
 * written strictly through Integra's vault storage seam (`host`).
 */

/** Decide whether a live assistant turn should execute on the compact 7-tool IntegraHarness. */
function shouldUseKernelTurn({ kernel, capabilities = [], settings = {}, active = null }) {
  if (!kernel || !Array.isArray(capabilities) || !capabilities.includes('integra_kernel_v2')) return false;
  if (active?.task_kind) return false; // Legacy multi-step plan/course/research wizards keep their own pipeline.
  return settings.provider === 'local' && settings.harness === 'kernel';
}

/** Build the `kernel.turn` RPC payload stamped with the active CapGate lease & peer compute cards. */
function buildKernelTurnPayload({ kernel, sessionId, message, active, task, said = [] }) {
  const lease = kernel.activeLease || kernel.refreshDefaultLease();
  const s = kernel.scopeConfig?.scopes || {};
  const activeScopes = [];
  if (s.vault) activeScopes.push('solo://vault');
  if (s.plans) activeScopes.push('solo://plans');
  if (s.atlasNews) activeScopes.push('solo://atlas', 'solo://news');
  if (s.inbox) activeScopes.push('subnet://', 'global://');
  if (s.sealed) activeScopes.push('sealed://');
  const meshPeers = kernel.collective?.listPeerCards?.() || [];
  return {
    session_id: sessionId,
    task_id: task?.id || null,
    message,
    active_note: active || null,
    lease_id: lease.leaseId,
    active_scopes: activeScopes,
    history: said.slice(-12),
    local_peer_id: kernel.identity.publicKey,
    mesh_peers: meshPeers,
    stream: true,
  };
}

/** Convert a `solo://<scope>/<relPath>` or plain relative URI into a safe vault-relative path. */
function vaultRelPath(uri) {
  const raw = String(uri || '').trim();
  if (!raw) throw new Error('Proposal operation requires a URI');
  if (/^solo:\/\/[^/]+\/(.+)$/i.test(raw)) return raw.replace(/^solo:\/\/[^/]+\//i, '');
  if (/^solo:\/\/(.+)$/i.test(raw)) return raw.replace(/^solo:\/\//i, '');
  if (/^[a-z]+:\/\//i.test(raw)) return null;
  return raw;
}

/**
 * Accept or reject a staged `CapGate` proposal (`ws_propose`), applying file changes strictly
 * through `host` (VaultHost) or publishing `.integra` packages via `kernel.networks`.
 */
async function resolveKernelProposal({ kernel, host, proposalId, accept, emit = () => {} }) {
  if (!kernel?.capGate?.proposals?.has(proposalId)) return null;
  if (!accept) {
    kernel.capGate.rejectProposal(proposalId);
    return { proposal_id: proposalId, status: 'rejected' };
  }
  const proposal = kernel.capGate.proposals.get(proposalId);
  const applied = [];
  const res = await kernel.capGate.approveAndApply(proposalId, async (op) => {
    if (op.op === 'publish' && kernel.networks) {
      const targetScopeId = String(op.targetScope || 'solo-local');
      const out = await kernel.networks.publishPackage({
        targetScopeId,
        kind: op.kind || 'drop',
        title: op.title || proposal.summary,
        files: op.files || { 'README.md': Buffer.from(String(op.content || ''), 'utf8') },
        publishToCommons: Boolean(op.publishToCommons),
      });
      applied.push({ op: 'publish', uri: op.uri, manifestHash: out.manifestHash });
      return null;
    }
    const rel = vaultRelPath(op.uri);
    if (!rel) throw new Error(`Unsupported proposal target URI: ${op.uri}`);
    if (op.op === 'delete') {
      const outcome = await host.handle('vault.apply', { op: 'remove', path: rel });
      if (outcome?.ok) emit({ type: 'applied', ...outcome });
      applied.push({ op: 'delete', path: rel, ok: Boolean(outcome?.ok) });
      return { op: 'delete', path: rel };
    }
    const outcome = await host.handle('vault.apply', {
      op: op.op === 'create' ? 'create' : 'write',
      path: rel,
      content: String(op.content ?? ''),
    });
    if (outcome?.ok) emit({ type: 'applied', ...outcome });
    applied.push({ op: op.op, path: rel, ok: Boolean(outcome?.ok) });
    return { op: op.op, path: rel };
  });
  return { proposal_id: proposalId, status: 'accepted', undo_id: res.undoId, applied };
}

module.exports = {
  shouldUseKernelTurn,
  buildKernelTurnPayload,
  resolveKernelProposal,
  vaultRelPath,
};
