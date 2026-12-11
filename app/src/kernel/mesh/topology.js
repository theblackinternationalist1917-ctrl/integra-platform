'use strict';
/*
 * Fractal Network Topology (Solo Cell <-> Working-Group Subnet <-> Global Network).
 *
 * Consolidates all shared collaboration (Docs, Plans, Atlas, News, Curricula, Chats, Calls,
 * Peer Drops, Collective AI) cleanly under Network scopes while honoring Organic Centralism:
 * every Subnet mirrors its parent Global Network's causal ACL + core program manifest index,
 * enabling any surviving cell to re-root and restart the Global Network if original nodes vanish.
 */
const { CausalAcl } = require('./causalAcl');
const { hashObject, signEnvelope, verifyEnvelope } = require('./crypto');

const SCOPE_KINDS = Object.freeze(['solo', 'subnet', 'global']);
const SERVICES = Object.freeze(['docs', 'chat', 'calls', 'drops', 'ai', 'packages', 'forge']);

class FractalTopology {
  constructor(identity) {
    this.identity = identity;
    this.scopes = new Map(); // scopeId -> ScopeRecord
  }

  /** Register a Solo Cell, Global Network, or Working-Group Subnet. */
  createScope({ id, kind, title, parentGlobalId = null, initialStewards = [] }) {
    if (!SCOPE_KINDS.includes(kind)) throw new Error(`Invalid scope kind: ${kind}`);
    if (kind === 'subnet' && !parentGlobalId) {
      throw new Error('A subnet must reference its parentGlobalId (or be explicitly federated)');
    }
    if (this.scopes.has(id)) throw new Error(`Scope already exists: ${id}`);

    const acl = new CausalAcl(id);
    acl.append('init_root', { initialStewards }, this.identity);

    const scope = {
      id,
      kind,
      title: String(title || id).slice(0, 120),
      parentGlobalId,
      acl,
      manifests: new Map(),     // manifestHash -> signed manifest (drops, plans, atlases, curricula, etc.)
      mirroredGlobals: new Map(), // globalId -> { aclLog, manifestIndex: Map<hash, manifest>, syncedAt }
      calls: new Map(),         // callId -> { initiator, areaId, participants: Set<pk>, createdAt }
    };
    this.scopes.set(id, scope);

    // If creating a Subnet under a known Global Network, register it in the Global ACL & mirror immediately.
    if (kind === 'subnet' && this.scopes.has(parentGlobalId)) {
      const parent = this.scopes.get(parentGlobalId);
      if (parent.acl.canWrite(this.identity.publicKey)) {
        parent.acl.append('create_subnet', { subnetId: id, title, stewards: initialStewards }, this.identity);
      }
      this.syncGlobalMirrorIntoSubnet(parentGlobalId, id);
    }
    return scope;
  }

  getScope(id) {
    const s = this.scopes.get(id);
    if (!s) throw new Error(`Unknown scope: ${id}`);
    return s;
  }

  listScopes(kind = null) {
    return [...this.scopes.values()]
      .filter((s) => !kind || s.kind === kind)
      .map((s) => ({
        id: s.id,
        kind: s.kind,
        title: s.title,
        parentGlobalId: s.parentGlobalId,
        rootEpoch: s.acl.state.rootEpoch,
        memberCount: s.acl.state.members.size,
        areaCount: s.acl.state.areas.size,
        manifestCount: s.manifests.size,
        mirroredGlobals: [...s.mirroredGlobals.keys()],
      }));
  }

  /** Canonical URI prefix for any scope (Solo, Subnet, or Global Network). */
  uriPrefix(scopeId) {
    const s = this.getScope(scopeId);
    if (s.kind === 'solo') return `solo://${s.id}`;
    if (s.kind === 'global') return `global://${s.id}`;
    return `subnet://${s.parentGlobalId}/${s.id}`;
  }

  /**
   * Single unified authorization gate for ALL consolidated network features:
   * Shared Docs, Network/Subnet Chats, Calls, Drops, Packages, Collective AI, and Forge.
   */
  authorize(scopeId, peerPubkey, service, { areaId = null, write = false } = {}) {
    if (!SERVICES.includes(service)) return { allowed: false, reason: `Unknown service: ${service}` };
    const scope = this.scopes.get(scopeId);
    if (!scope) return { allowed: false, reason: 'Unknown scope' };
    const ok = write ? scope.acl.canWrite(peerPubkey, areaId) : scope.acl.canRead(peerPubkey, areaId);
    if (!ok) return { allowed: false, reason: `Peer lacks ${write ? 'write' : 'read'} access in ${scopeId}` };
    return {
      allowed: true,
      scopeKind: scope.kind,
      role: scope.acl.roleOf(peerPubkey, areaId),
      rootEpoch: scope.acl.state.rootEpoch,
      readableAreas: scope.acl.readableAreas(peerPubkey),
    };
  }

  /** Publish a signed manifest into any scope (Solo, Subnet, or Global Network). */
  publishManifest(scopeId, manifest) {
    const scope = this.getScope(scopeId);
    if (!verifyEnvelope(manifest)) throw new Error('Refusing unsigned or invalid manifest');
    const auth = this.authorize(scopeId, manifest.signer, 'packages', { areaId: manifest.areaId || null, write: true });
    if (!auth.allowed) throw new Error(auth.reason);
    const hash = hashObject(manifest, 'integra:pkg:manifest:v2');
    scope.manifests.set(hash, { ...manifest, manifestHash: hash });
    // Propagate Global manifests into local Subnets automatically (Organic Centralism mirroring).
    if (scope.kind === 'global') {
      for (const sub of this.scopes.values()) {
        if (sub.kind === 'subnet' && sub.parentGlobalId === scopeId) {
          this.syncGlobalMirrorIntoSubnet(scopeId, sub.id);
        }
      }
    }
    return hash;
  }

  /** Mirror a Global Network's full causal ACL + signed manifest index into a Subnet/Solo cell. */
  syncGlobalMirrorIntoSubnet(globalId, targetScopeId) {
    const globalScope = this.getScope(globalId);
    const target = this.getScope(targetScopeId);
    target.mirroredGlobals.set(globalId, {
      title: globalScope.title,
      aclLog: globalScope.acl.exportLog(),
      manifests: [...globalScope.manifests.values()],
      syncedAt: Date.now(),
    });
    return target.mirroredGlobals.get(globalId);
  }

  /**
   * Seamlessly fuse any existing standalone network into another network as a subnet
   * (or detach it back to top-level when `parentGlobalId` is null), guarding against cycles.
   */
  fuseAsSubnet(childId, parentGlobalId) {
    const child = this.getScope(childId);
    if (!parentGlobalId) {
      child.parentGlobalId = null;
      child.kind = child.kind === 'solo' ? 'solo' : 'global';
      return child;
    }
    if (childId === parentGlobalId) throw new Error('A network cannot be fused into itself');
    const parent = this.getScope(parentGlobalId);
    // Cycle check: walk ancestors from parent upward.
    let cursor = parent;
    while (cursor?.parentGlobalId) {
      if (cursor.parentGlobalId === childId) throw new Error('Cannot fuse a network into one of its own subnets');
      cursor = this.scopes.get(cursor.parentGlobalId);
    }
    child.parentGlobalId = parentGlobalId;
    child.kind = 'subnet';
    this.syncGlobalMirrorIntoSubnet(parentGlobalId, childId);
    return child;
  }

  /**
   * Organic Centralism Restart: if original Global Network nodes disappear permanently,
   * any surviving Subnet or Solo cell holding its mirror can re-instantiate the Global Network
   * cleanly under a cryptographically verifiable continuation epoch.
   */
  restartGlobalFromMirror(survivingScopeId, globalId, { continuationId, endorsements = [], newAdmins = null, reason = 'node-loss-recovery' }) {
    const survivor = this.getScope(survivingScopeId);
    const mirror = survivor.mirroredGlobals.get(globalId);
    if (!mirror) throw new Error(`Scope ${survivingScopeId} holds no mirror of global network ${globalId}`);

    const acl = new CausalAcl(globalId);
    acl.ingestLog(mirror.aclLog);
    const beforeEpoch = acl.state.rootEpoch;
    acl.append('re_root_continuation', {
      continuationId,
      endorsements,
      newAdmins: newAdmins || [this.identity.publicKey],
      minQuorum: Math.max(1, endorsements.length ? 2 : 1),
      reason,
    }, this.identity);
    if (acl.state.rootEpoch <= beforeEpoch) {
      throw new Error('Continuation failed quorum verification — cannot restart Global Network');
    }

    const restarted = {
      id: globalId,
      kind: 'global',
      title: mirror.title,
      parentGlobalId: null,
      acl,
      manifests: new Map(mirror.manifests.map((m) => [m.manifestHash, m])),
      mirroredGlobals: new Map(),
      calls: new Map(),
    };
    this.scopes.set(globalId, restarted);
    return restarted;
  }

  /** Open an authenticated call room scoped to a Global Network or Subnet (replacing isolated call auth). */
  openCall(scopeId, callId, { areaId = null } = {}) {
    const auth = this.authorize(scopeId, this.identity.publicKey, 'calls', { areaId, write: false });
    if (!auth.allowed) throw new Error(auth.reason);
    const scope = this.getScope(scopeId);
    const ticket = signEnvelope({
      scopeId, callId, areaId, rootEpoch: auth.rootEpoch, op: 'call_open', ts: Date.now(),
    }, this.identity.secretKey, this.identity.publicKey);
    const room = { callId, areaId, ticket, participants: new Set([this.identity.publicKey]), createdAt: Date.now() };
    scope.calls.set(callId, room);
    return room;
  }
}

module.exports = { FractalTopology, SCOPE_KINDS, SERVICES };
