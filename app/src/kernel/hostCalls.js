'use strict';
/*
 * Engine Host Calls Bridge for Integra's Clean-Slate Kernel (`src/kernel/hostCalls.js`).
 *
 * Exposes the locked 7-tool contract (`ws_browse`, `ws_search`, `ws_read`, `ws_propose`,
 * `studio_emit`, `studio_diagnostics`, `commons_search`, `osint_check_url`) to the Python
 * engine through `engineHostCalls.js` — enforcing CapGate CapabilityLeases on every single call
 * and returning structured Ring 1 inline session-grant requests instead of blocking OS dialogs.
 */

function createKernelHostCalls({ kernel, getDefaultLease, onStudioEvent = () => {}, onProposal = () => {} }) {
  const resolveLease = (args) => {
    const id = args?.lease_id || args?.leaseId;
    if (id) return kernel.capGate.assertLive(id);
    const fallback = typeof getDefaultLease === 'function' ? getDefaultLease() : null;
    if (!fallback) throw new Error('No active CapGate CapabilityLease for this assistant turn');
    return kernel.capGate.assertLive(fallback);
  };

  return {
    'kernel.ws_browse': async (args = {}) => {
      const lease = resolveLease(args);
      return { items: kernel.graph.browse(lease, args) };
    },

    'kernel.ws_search': async (args = {}) => {
      const lease = resolveLease(args);
      return { hits: kernel.graph.search(lease, args) };
    },

    'kernel.ws_read': async (args = {}) => {
      const lease = resolveLease(args);
      return kernel.graph.read(lease, args);
    },

    'kernel.ws_propose': async (args = {}) => {
      const lease = resolveLease(args);
      const proposal = kernel.capGate.stageProposal(lease.leaseId, {
        summary: args.summary,
        ops: args.ops,
      });
      onProposal(proposal);
      return { proposalId: proposal.proposalId, status: proposal.status, opsCount: proposal.ops.length };
    },

    'kernel.studio_emit': async (args = {}) => {
      const lease = resolveLease(args);
      const res = kernel.studio.emit(lease, {
        widgetId: args.widgetId || args.widget_id,
        title: args.title,
        html: args.html,
        css: args.css,
        js: args.js,
        bindings: args.bindings,
        action: args.action || 'render',
      });
      onStudioEvent({ type: 'studio_widget', ...res, title: args.title || res.widgetId });
      return res;
    },

    'kernel.studio_diagnostics': async (args = {}) => {
      resolveLease(args);
      return kernel.studio.getDiagnostics(args.widgetId || args.widget_id);
    },

    'kernel.commons_search': async (args = {}) => {
      resolveLease(args);
      return { packages: kernel.commons.search(args) };
    },

    'kernel.check_url': async (args = {}) => {
      const lease = resolveLease(args);
      try {
        kernel.capGate.assertCanFetchUrl(lease.leaseId, args.url);
        return { allowed: true };
      } catch (err) {
        if (err.code === 'RING1_NEEDS_SESSION_GRANT') {
          return { allowed: false, needsSessionGrant: true, grantKind: err.grantKind, target: err.target, reason: err.message };
        }
        throw err;
      }
    },

    'kernel.check_mesh': async (args = {}) => {
      const lease = resolveLease(args);
      try {
        kernel.capGate.assertCanDispatchMesh(lease.leaseId, args.area_ids || ['general']);
        return { allowed: true };
      } catch (err) {
        if (err.code === 'RING1_NEEDS_SESSION_GRANT') {
          return { allowed: false, needsSessionGrant: true, grantKind: err.grantKind, reason: err.message };
        }
        throw err;
      }
    },

    'kernel.mesh_peers': async (args = {}) => {
      resolveLease(args);
      return { peers: kernel.collective?.listPeerCards?.() || [] };
    },

    'kernel.mesh_dispatch': async (args = {}) => {
      const lease = resolveLease(args);
      if (!kernel.collective) throw new Error('CollectiveAI transport is not initialized');
      return kernel.collective.dispatchTask({
        leaseId: lease.leaseId,
        peerId: args.peer_id || args.peerId,
        task: args.task || {},
        scopeId: args.scope_id || args.scopeId || null,
      });
    },
  };
}

module.exports = { createKernelHostCalls };
