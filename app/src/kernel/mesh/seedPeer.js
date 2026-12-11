'use strict';
/*
 * Blind Encrypted Seed Peer (`integra-seed`).
 *
 * Solves asynchronous peer file drops across timezones AND Organic Centralism continuity
 * without trusting any server: holds ONLY encrypted CAS chunks + Ed25519-signed manifests
 * and causal ACL logs. Holds ZERO vault/area decryption keys and enforces per-scope quotas.
 */
const { verifyEnvelope, hashObject } = require('./crypto');

const DEFAULT_QUOTA_BYTES = 512 * 1024 * 1024; // 512 MiB default per scope

class BlindSeedPeer {
  /**
   * @param {object} opts
   * @param {string} opts.id - Peer identifier
   * @param {import('./cas').CasStore} opts.cas - Ciphertext-only CAS store
   * @param {number} [opts.quotaBytesPerScope]
   */
  constructor({ id = 'seed-0', cas, quotaBytesPerScope = DEFAULT_QUOTA_BYTES }) {
    this.id = id;
    this.cas = cas;
    this.quotaBytesPerScope = quotaBytesPerScope;
    this.scopeUsage = new Map();  // scopeId -> bytes stored
    this.manifests = new Map();   // scopeId -> Map<manifestHash, signedManifest>
    this.aclLogs = new Map();     // scopeId -> Map<entryHash, signedEntry>
  }

  /** Accept a ciphertext chunk strictly verified by its content hash, enforcing scope quota. */
  async storeCipherChunk(scopeId, cipherBytes, expectedHash) {
    const buf = Buffer.isBuffer(cipherBytes) ? cipherBytes : Buffer.from(cipherBytes);
    const used = this.scopeUsage.get(scopeId) || 0;
    const already = expectedHash ? await this.cas.has(expectedHash) : false;
    if (!already && used + buf.length > this.quotaBytesPerScope) {
      throw new Error(`Blind seed quota exceeded for scope ${scopeId}`);
    }
    const hash = await this.cas.putCipherChunk(buf, expectedHash);
    if (!already) this.scopeUsage.set(scopeId, used + buf.length);
    return hash;
  }

  /** Store a signed manifest envelope (blind to any encrypted file contents). */
  storeManifest(scopeId, manifest) {
    if (!verifyEnvelope(manifest)) throw new Error('Blind seed rejected unsigned manifest');
    const hash = hashObject(manifest, 'integra:pkg:manifest:v2');
    let bucket = this.manifests.get(scopeId);
    if (!bucket) { bucket = new Map(); this.manifests.set(scopeId, bucket); }
    bucket.set(hash, manifest);
    return hash;
  }

  /** Store signed causal ACL log entries so surviving cells can bootstrap or re-root offline. */
  storeAclLog(scopeId, entries) {
    let bucket = this.aclLogs.get(scopeId);
    if (!bucket) { bucket = new Map(); this.aclLogs.set(scopeId, bucket); }
    let accepted = 0;
    for (const entry of entries || []) {
      const { hash, ...signed } = entry;
      if (signed.scopeId !== scopeId || !verifyEnvelope(signed)) continue;
      const computed = hashObject(signed, 'integra:acl:entry:v2');
      if (hash && hash !== computed) continue;
      if (!bucket.has(computed)) {
        bucket.set(computed, { ...signed, hash: computed });
        accepted += 1;
      }
    }
    return accepted;
  }

  listManifests(scopeId) {
    return [...(this.manifests.get(scopeId)?.values() || [])];
  }

  getAclLog(scopeId) {
    return [...(this.aclLogs.get(scopeId)?.values() || [])];
  }

  /** Peer adapter interface directly consumable by `CasStore.fetchFromPeers()`. */
  asFetchPeer() {
    return {
      id: this.id,
      hasChunk: (hash) => this.cas.has(hash),
      fetchChunk: (hash) => this.cas.getCipherChunk(hash),
    };
  }
}

module.exports = { BlindSeedPeer, DEFAULT_QUOTA_BYTES };
