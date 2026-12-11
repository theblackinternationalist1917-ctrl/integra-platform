'use strict';
/*
 * Kernel 3: CapGate — Capability-Based Security & Smooth Three-Ring Permissions.
 *
 * Replaces binary "Cancel / Allow once" native OS modals and the crippled Shared Vault AI fork:
 * - Ring 0 (Autonomous): Read/search/outline + deterministic sandbox compute inside leased scopes.
 * - Ring 1 (Session Pill): Domain allowlists, non-sealed mesh dispatch, hash-pinned skills/widgets.
 * - Ring 2 (Always Reviewed): Atomic ChangeSets with optimistic SHA-256 locks + undo, publishing,
 *   host shell commands, and audited widget-to-plugin promotion.
 */
const crypto = require('node:crypto');

const ACTORS = Object.freeze(['local-agent', 'peer-agent', 'studio-widget', 'mesh-worker']);
const DEFAULT_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

function normPrefix(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

function matchesAnyPrefix(uri, prefixes) {
  const u = String(uri || '');
  return prefixes.some((pref) => {
    const p = normPrefix(pref);
    return p === '*' || u === p || u.startsWith(p + '/') || (p.endsWith('://') && u.startsWith(p));
  });
}

class CapGate {
  constructor() {
    this.generation = 1;
    this.leases = new Map();       // leaseId -> lease
    this.proposals = new Map();    // proposalId -> staged ChangeSet
    this.trustedHashes = new Set(); // SHA-256 / BLAKE2b hashes explicitly approved (skills/widgets)
    this.undoStack = [];           // recent applied ChangeSets for 1-click undo
  }

  /** Rotate generation (e.g. vault switch, app lock, policy epoch change), invalidating all active leases. */
  invalidateAll(reason = 'context-changed') {
    this.generation += 1;
    this.leases.clear();
    this.proposals.clear();
    return { generation: this.generation, reason };
  }

  /**
   * Mint a scoped CapabilityLease intersecting User Read Scope with CausalACL (if in a shared scope).
   */
  mintLease({
    actor = 'local-agent',
    requesterPubkey = 'local',
    scopeId = 'solo',
    policyEpoch = 1,
    userReadScopes = ['solo://'],
    aclReadableAreas = ['general'],
    allowSealedAreas = false,
    writeScopes = [],
    netAllowlist = [],
    computeSandbox = 'readonly-py-wasm',
    allowMeshDispatch = false,
    ttlMs = DEFAULT_TTL_MS,
  } = {}) {
    if (!ACTORS.includes(actor)) throw new Error(`Invalid capability actor: ${actor}`);
    const leaseId = crypto.randomBytes(16).toString('hex');
    const areas = new Set(aclReadableAreas.filter((a) => allowSealedAreas || !String(a).startsWith('sealed')));
    const lease = {
      leaseId,
      generation: this.generation,
      actor,
      requesterPubkey,
      scopeId,
      policyEpoch,
      readScopes: [...new Set(userReadScopes.map(normPrefix).filter(Boolean))],
      readableAreas: areas,
      // Peer agents, studio widgets, and remote mesh workers are strictly read-only on host storage.
      writeScopes: actor === 'local-agent' ? [...new Set(writeScopes.map(normPrefix).filter(Boolean))] : [],
      netAllowlist: new Set(netAllowlist.map((d) => String(d).toLowerCase().trim()).filter(Boolean)),
      computeSandbox: actor === 'studio-widget' ? 'none' : computeSandbox,
      allowMeshDispatch: actor === 'local-agent' && Boolean(allowMeshDispatch),
      expiresAt: Date.now() + ttlMs,
    };
    this.leases.set(leaseId, lease);
    return lease;
  }

  /** Verify that a lease is live, unexpired, and matches current generation & policy epoch. */
  assertLive(leaseOrId, expectedEpoch = null) {
    const id = typeof leaseOrId === 'string' ? leaseOrId : leaseOrId?.leaseId;
    const lease = this.leases.get(id);
    if (!lease) throw new Error('Capability lease is missing or revoked');
    if (lease.generation !== this.generation) throw new Error('Capability lease expired after workspace switch');
    if (Date.now() > lease.expiresAt) {
      this.leases.delete(id);
      throw new Error('Capability lease timed out');
    }
    if (expectedEpoch !== null && lease.policyEpoch !== expectedEpoch) {
      throw new Error('Capability lease invalidated by ACL epoch change');
    }
    return lease;
  }

  revokeLease(leaseId) {
    return this.leases.delete(leaseId);
  }

  /** Ring 0: Check autonomous read access to a URI + areaId. */
  canRead(leaseOrId, uri, areaId = 'general', expectedEpoch = null) {
    try {
      const lease = this.assertLive(leaseOrId, expectedEpoch);
      if (uri.startsWith('buf://')) return true; // Ephemeral buffers belong to the active turn.
      if (!lease.readableAreas.has(areaId || 'general')) return false;
      return matchesAnyPrefix(uri, lease.readScopes);
    } catch {
      return false;
    }
  }

  assertCanRead(leaseOrId, uri, areaId = 'general', expectedEpoch = null) {
    if (!this.canRead(leaseOrId, uri, areaId, expectedEpoch)) {
      throw new Error(`Read denied by CapGate for ${uri}`);
    }
  }

  /** Ring 1: Grant a session-scoped domain for external research/OSINT fetches (non-blocking pill). */
  grantSessionDomain(leaseId, hostname) {
    const lease = this.assertLive(leaseId);
    const clean = String(hostname || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
    if (!clean || !/^[a-z0-9.-]+$/.test(clean)) throw new Error('Invalid hostname');
    lease.netAllowlist.add(clean);
    return [...lease.netAllowlist];
  }

  assertCanFetchUrl(leaseId, rawUrl) {
    const lease = this.assertLive(leaseId);
    let parsed;
    try { parsed = new URL(rawUrl); } catch { throw new Error('Invalid URL'); }
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('Only HTTP(S) URLs are allowed');
    const host = parsed.hostname.toLowerCase();
    for (const allowed of lease.netAllowlist) {
      if (host === allowed || host.endsWith('.' + allowed)) return true;
    }
    const err = new Error(`Domain "${host}" is not in this session's research allowlist`);
    err.code = 'RING1_NEEDS_SESSION_GRANT';
    err.grantKind = 'domain';
    err.target = host;
    throw err;
  }

  /** Ring 1: Enable non-sealed task dispatch to online peers for this session. */
  grantSessionMeshDispatch(leaseId, enabled = true) {
    const lease = this.assertLive(leaseId);
    if (lease.actor !== 'local-agent') throw new Error('Only local agents may dispatch mesh tasks');
    lease.allowMeshDispatch = Boolean(enabled);
    return lease.allowMeshDispatch;
  }

  assertCanDispatchMesh(leaseId, sourceAreas = ['general']) {
    const lease = this.assertLive(leaseId);
    if (!lease.allowMeshDispatch) {
      const err = new Error('Mesh worker dispatch requires session opt-in');
      err.code = 'RING1_NEEDS_SESSION_GRANT';
      err.grantKind = 'mesh_dispatch';
      throw err;
    }
    if (sourceAreas.some((a) => String(a).startsWith('sealed'))) {
      throw new Error('Sealed-area content may never be dispatched to remote mesh peers');
    }
    return true;
  }

  /** Ring 1/2: Hash-pinned trust for Forge Skills and promoted Studio Widgets. */
  pinTrustedHash(contentHash) {
    if (!/^[0-9a-f]{64}$/.test(String(contentHash || ''))) throw new Error('Invalid content hash');
    this.trustedHashes.add(contentHash);
  }

  isHashTrusted(contentHash) { return this.trustedHashes.has(contentHash); }

  /**
   * Ring 2: Stage an atomic mutation proposal (NEVER applied silently by an LLM!).
   * Returns a reviewable proposalId for the UI Review Card.
   */
  stageProposal(leaseId, { summary, ops }) {
    const lease = this.assertLive(leaseId);
    if (!Array.isArray(ops) || !ops.length) throw new Error('Proposal must include at least one operation');
    for (const op of ops) {
      if (!op || !op.uri || !['create', 'patch', 'replace', 'delete', 'publish'].includes(op.op)) {
        throw new Error('Invalid mutation operation');
      }
      if (lease.actor === 'local-agent' && lease.writeScopes.length && !matchesAnyPrefix(op.uri, lease.writeScopes)) {
        throw new Error(`Write target outside leased writeScopes: ${op.uri}`);
      }
    }
    const proposalId = crypto.randomBytes(12).toString('hex');
    const proposal = {
      proposalId,
      leaseId: lease.leaseId,
      generation: lease.generation,
      actor: lease.actor,
      summary: String(summary || 'Proposed changes').slice(0, 300),
      ops,
      status: 'pending',
      createdAt: Date.now(),
    };
    this.proposals.set(proposalId, proposal);
    return proposal;
  }

  /** Apply an explicitly user-approved proposal via an optimistic-locked writer callback. */
  async approveAndApply(proposalId, applyOpFn) {
    const p = this.proposals.get(proposalId);
    if (!p || p.status !== 'pending') throw new Error('Proposal is missing or already resolved');
    if (p.generation !== this.generation) throw new Error('Proposal expired after workspace switch');
    const undoOps = [];
    for (const op of p.ops) {
      const undo = await applyOpFn(op);
      if (undo) undoOps.push(undo);
    }
    p.status = 'applied';
    const undoId = crypto.randomBytes(8).toString('hex');
    this.undoStack.push({ undoId, proposalId, summary: p.summary, undoOps, appliedAt: Date.now() });
    if (this.undoStack.length > 32) this.undoStack.shift();
    return { proposalId, undoId, appliedCount: p.ops.length };
  }

  rejectProposal(proposalId) {
    const p = this.proposals.get(proposalId);
    if (p && p.status === 'pending') p.status = 'rejected';
    return Boolean(p);
  }
}

module.exports = { CapGate, ACTORS, matchesAnyPrefix };
