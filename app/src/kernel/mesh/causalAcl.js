'use strict';
/*
 * Keyhive / BeeKEM-inspired Causal Authority Graph & Per-Area Epoch Keys.
 *
 * Replaces fragile full-vault checkpoints and single-admin bottlenecks:
 * - Signed, hash-chained capability ops converge deterministically offline.
 * - Each Area inside a Global Network or Subnet holds its own XChaCha20-Poly1305 epoch key;
 *   revoking a member from Area X rotates ONLY Area X (epoch + 1), never locking unrelated areas.
 * - Organic Centralism Survival (`re_root_continuation`): if original Global Network roots vanish,
 *   any surviving Subnet/Cell holding the causal log can verify quorum signatures and re-root cleanly.
 */
const {
  hashObject,
  signEnvelope,
  verifyEnvelope,
  generateSymmetricKey,
  wrapKeyForPeer,
  unwrapKeyForPeer,
} = require('./crypto');

const ROLES = Object.freeze(['none', 'read', 'write', 'steward', 'admin']);
const ROLE_RANK = Object.freeze({ none: 0, read: 1, write: 2, steward: 3, admin: 4 });
const VALID_OPS = new Set([
  'init_root', 'grant', 'revoke', 'create_area', 'rotate_area_epoch', 'create_subnet', 're_root_continuation',
]);

function roleAtLeast(role, required) {
  return (ROLE_RANK[role] || 0) >= (ROLE_RANK[required] || 0);
}

class CausalAcl {
  constructor(scopeId) {
    this.scopeId = String(scopeId);
    this.entries = new Map(); // entryHash -> signedEntry
    this.order = [];          // deterministic topological order of hashes
    this.state = this.#emptyState();
  }

  #emptyState() {
    return {
      initialized: false,
      rootEpoch: 0,
      members: new Map(),   // pubkey -> role
      areas: new Map(),     // areaId -> { epoch, members: Map<pk, role>, wrappedKeys: Map<pk, hex>, prevEpochKeys: [] }
      subnets: new Map(),   // subnetId -> { title, stewards: Set<pk>, createdAt }
      continuations: [],    // re-root records for node-loss survival
    };
  }

  heads() {
    const referenced = new Set();
    for (const entry of this.entries.values()) {
      for (const p of entry.parents || []) referenced.add(p);
    }
    return [...this.entries.keys()].filter((h) => !referenced.has(h)).sort();
  }

  /** Create and append a signed causal ACL operation. */
  append(op, body, identity) {
    if (!VALID_OPS.has(op)) throw new Error(`Unknown causal ACL op: ${op}`);
    const payload = {
      v: 2,
      scopeId: this.scopeId,
      op,
      parents: this.heads(),
      ts: Date.now(),
      ...body,
    };
    const signed = signEnvelope(payload, identity.secretKey, identity.publicKey);
    const hash = hashObject(signed, 'integra:acl:entry:v2');
    this.ingest({ ...signed, hash });
    return { hash, entry: this.entries.get(hash) };
  }

  /** Verify and merge an incoming causal ACL entry from any peer or mirror. */
  ingest(entry) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid ACL entry');
    const { hash, ...signed } = entry;
    if (signed.scopeId !== this.scopeId) throw new Error('ACL entry belongs to another scope');
    if (!VALID_OPS.has(signed.op)) throw new Error(`Unsupported ACL op: ${signed.op}`);
    if (!verifyEnvelope(signed)) throw new Error('Invalid ACL entry signature');
    const computed = hashObject(signed, 'integra:acl:entry:v2');
    if (hash && hash !== computed) throw new Error('ACL entry hash mismatch');
    if (this.entries.has(computed)) return false;
    this.entries.set(computed, { ...signed, hash: computed });
    this.#recompute();
    return true;
  }

  exportLog() {
    return this.order.map((h) => this.entries.get(h));
  }

  ingestLog(log) {
    let added = 0;
    for (const entry of log || []) if (this.ingest(entry)) added += 1;
    return added;
  }

  #topoSort() {
    const remaining = new Map(this.entries);
    const placed = new Set();
    const out = [];
    while (remaining.size) {
      const ready = [...remaining.entries()]
        .filter(([, e]) => (e.parents || []).every((p) => placed.has(p) || !this.entries.has(p)))
        .sort(([ha, a], [hb, b]) => (a.ts - b.ts) || ha.localeCompare(hb));
      if (!ready.length) throw new Error('Causal ACL graph contains a cycle');
      for (const [h] of ready) {
        placed.add(h);
        out.push(h);
        remaining.delete(h);
      }
    }
    return out;
  }

  #recompute() {
    const order = this.#topoSort();
    const s = this.#emptyState();
    for (const h of order) {
      const e = this.entries.get(h);
      const actorRole = s.members.get(e.signer) || 'none';
      if (e.op === 'init_root') {
        if (s.initialized) continue;
        s.initialized = true;
        s.rootEpoch = 1;
        s.members.set(e.signer, 'admin');
        for (const pk of e.initialStewards || []) s.members.set(pk, 'steward');
        continue;
      }
      if (!s.initialized) continue;

      if (e.op === 'grant' && roleAtLeast(actorRole, 'steward')) {
        if (!ROLES.includes(e.role) || e.role === 'none') continue;
        if (e.role === 'admin' && actorRole !== 'admin') continue;
        if (e.areaId) {
          const area = s.areas.get(e.areaId);
          if (area) area.members.set(e.subject, e.role);
        } else {
          s.members.set(e.subject, e.role);
        }
      } else if (e.op === 'revoke' && roleAtLeast(actorRole, 'steward')) {
        if (s.members.get(e.subject) === 'admin' && actorRole !== 'admin') continue;
        if (e.areaId) {
          const area = s.areas.get(e.areaId);
          if (area) {
            area.members.delete(e.subject);
            area.wrappedKeys.delete(e.subject);
          }
        } else {
          s.members.delete(e.subject);
          for (const area of s.areas.values()) {
            area.members.delete(e.subject);
            area.wrappedKeys.delete(e.subject);
          }
        }
      } else if (e.op === 'create_area' && roleAtLeast(actorRole, 'steward')) {
        if (!e.areaId || s.areas.has(e.areaId)) continue;
        const members = new Map(Object.entries(e.members || {}));
        members.set(e.signer, 'admin');
        s.areas.set(e.areaId, {
          areaId: e.areaId,
          sealed: Boolean(e.sealed),
          epoch: 1,
          members,
          wrappedKeys: new Map(Object.entries(e.wrappedKeys || {})),
        });
      } else if (e.op === 'rotate_area_epoch' && roleAtLeast(actorRole, 'steward')) {
        const area = s.areas.get(e.areaId);
        if (!area || typeof e.epoch !== 'number' || e.epoch <= area.epoch) continue;
        area.epoch = e.epoch;
        area.wrappedKeys = new Map(Object.entries(e.wrappedKeys || {}));
        for (const removed of e.removed || []) area.members.delete(removed);
      } else if (e.op === 'create_subnet' && roleAtLeast(actorRole, 'steward')) {
        if (!e.subnetId) continue;
        s.subnets.set(e.subnetId, {
          subnetId: e.subnetId,
          title: String(e.title || e.subnetId).slice(0, 120),
          stewards: new Set([e.signer, ...(e.stewards || [])]),
          createdAt: e.ts,
        });
      } else if (e.op === 're_root_continuation') {
        // Organic Centralism survival: verify quorum of surviving stewards/members (or single survivor if quorum=1).
        const eligible = [...s.members.entries()].filter(([, r]) => roleAtLeast(r, 'steward')).map(([pk]) => pk);
        const quorumNeeded = Math.max(1, Math.min(eligible.length, Number(e.minQuorum || 1)));
        const validEndorsements = new Set();
        if (eligible.includes(e.signer)) validEndorsements.add(e.signer);
        for (const end of e.endorsements || []) {
          if (verifyEnvelope(end) && end.continuationId === e.continuationId && eligible.includes(end.signer)) {
            validEndorsements.add(end.signer);
          }
        }
        if (validEndorsements.size < quorumNeeded) continue;
        s.rootEpoch += 1;
        for (const pk of e.newAdmins || [e.signer]) s.members.set(pk, 'admin');
        s.continuations.push({
          continuationId: e.continuationId,
          rootEpoch: s.rootEpoch,
          endorsers: [...validEndorsements],
          reason: String(e.reason || ''),
          ts: e.ts,
        });
      }
    }
    this.order = order;
    this.state = s;
  }

  roleOf(pubkey, areaId = null) {
    const base = this.state.members.get(pubkey) || 'none';
    if (base === 'none') return 'none';
    if (!areaId) return base;
    const area = this.state.areas.get(areaId);
    if (!area) return base;
    return area.members.get(pubkey) || 'none';
  }

  canRead(pubkey, areaId = null) { return roleAtLeast(this.roleOf(pubkey, areaId), 'read'); }
  canWrite(pubkey, areaId = null) { return roleAtLeast(this.roleOf(pubkey, areaId), 'write'); }
  readableAreas(pubkey) {
    const out = ['general'];
    for (const [areaId] of this.state.areas) {
      if (this.canRead(pubkey, areaId)) out.push(areaId);
    }
    return out;
  }

  /** Helper: mint a new Area with wrapped per-member epoch-1 key. */
  createAreaWithKey(areaId, memberRoles, identity, { sealed = true } = {}) {
    const areaKey = generateSymmetricKey();
    const members = { ...memberRoles, [identity.publicKey]: 'admin' };
    const wrappedKeys = {};
    for (const pk of Object.keys(members)) wrappedKeys[pk] = wrapKeyForPeer(areaKey, pk);
    const res = this.append('create_area', { areaId, sealed, members, wrappedKeys }, identity);
    return { ...res, areaKey };
  }

  /** Helper: revoke member(s) from one Area and rotate ONLY that Area's symmetric key. */
  revokeFromAreaAndRotate(areaId, removedPubkeys, identity) {
    const area = this.state.areas.get(areaId);
    if (!area) throw new Error(`Unknown area: ${areaId}`);
    const removedSet = new Set(removedPubkeys);
    const newKey = generateSymmetricKey();
    const wrappedKeys = {};
    for (const [pk] of area.members) {
      if (!removedSet.has(pk)) wrappedKeys[pk] = wrapKeyForPeer(newKey, pk);
    }
    const nextEpoch = area.epoch + 1;
    const res = this.append('rotate_area_epoch', {
      areaId, epoch: nextEpoch, removed: [...removedSet], wrappedKeys,
    }, identity);
    return { ...res, areaKey: newKey, epoch: nextEpoch };
  }

  /** Unwrap the current Area epoch key for this device's identity. */
  unwrapAreaKey(areaId, identity) {
    const area = this.state.areas.get(areaId);
    if (!area) throw new Error(`Unknown area: ${areaId}`);
    const wrapped = area.wrappedKeys.get(identity.publicKey);
    if (!wrapped) throw new Error(`This device has no key for area "${areaId}"`);
    return { epoch: area.epoch, key: unwrapKeyForPeer(wrapped, identity) };
  }

  /** Organic Centralism: produce a signed endorsement to restart/re-root a surviving network. */
  endorseContinuation(continuationId, identity) {
    return signEnvelope({ scopeId: this.scopeId, continuationId, op: 'endorse_continuation' },
      identity.secretKey, identity.publicKey);
  }
}

module.exports = { CausalAcl, ROLES, ROLE_RANK, roleAtLeast };
