'use strict';
const { stateHash } = require('./signedState');
const { MAX_PACKET } = require('./permissions');
const HASH = /^[0-9a-f]{64}$/;
const CHUNK = 1024 * 1024;
const BASE_MAX = 96 * 1024 * 1024;
const MAX_POLICY_PARTS = 16;
const POLICY_BATCH_MS = 30 * 1000;

/** Policy negotiation is separate from document exchange. No participant's claim that
 * a policy is current makes it trusted: SharedVault checks its administrator signatures. */
class PeerPolicy {
  constructor(peer, send) {
    this.peer = peer; this.send = send; this.remote = null; this.sent = null;
    this.started = null; this.want = null; this.incoming = null;
    this.policyIncoming = null; this.policyTimer = null;
    this.requests = new Set(); this.provided = new Set(); this.deferred = new Set();
  }
  get ready() {
    const policy = this.peer.shared.permissions;
    return this.peer.authed && !this.peer.closed && !this.peer.awaitingContinuation && !this.peer.continuationPending && policy?.ready === true && !policy.busy && this.remote === policy.hash;
  }

  /**
   * Whether this checkpoint is still worth asking for: one the current cut allows, or one a
   * continuation is adopting (which is not the current policy yet). A permissions object with no
   * `allowedBase` has nothing to say about it, so nothing is filtered — the original meaning of
   * `allowedBase?.(hash) === false`, kept so an unavailable policy is not mistaken for a refusal.
   */
  #wanted(hash) {
    const allowed = this.peer.shared.permissions?.allowedBase?.(hash);
    if (allowed !== false) return true;
    return this.peer.shared.runtime?.awaiting?.(hash) === true;
  }

  announce() {
    const policy = this.peer.shared.permissions;
    const hash = policy?.hash || null, ready = policy?.ready === true && !policy.busy;
    const token = `${hash}:${ready}`;
    if (this.sent === token) return;
    this.sent = token;
    if (!ready) this.started = null;
    if (policy?.allowedBase) {
      for (const requested of this.requests) if (!this.#wanted(requested)) this.requests.delete(requested);
      for (const requested of this.deferred) if (!this.#wanted(requested)) this.deferred.delete(requested);
      if (this.want && !this.#wanted(this.want)) { this.want = null; this.incoming = null; }
      this.#next();
    }
    const packets = policy?.packets?.() || [policy?.packet?.()];
    const payloads = (packets.length ? packets : [null]).map(packet => packet ? Buffer.from(JSON.stringify(packet)) : Buffer.alloc(0));
    if (payloads.length > MAX_POLICY_PARTS || payloads.some(payload => payload.length > MAX_PACKET)) throw new Error('Local permission announcement is too large');
    for (let index = 0; index < payloads.length; index++) {
      this.send('POLICY', { hash, ready, parts: payloads.length, index }, payloads[index]);
    }
    this.digest();
  }

  async receive(header, payload) {
    if ((header.hash !== null && !HASH.test(header.hash)) || typeof header.ready !== 'boolean'
      || (header.ready && !header.hash)) throw new Error('Invalid shared-vault policy announcement');
    const parts = header.parts === undefined ? 1 : header.parts, index = header.index === undefined ? 0 : header.index;
    if ((header.parts === undefined) !== (header.index === undefined) || !Number.isSafeInteger(parts)
      || parts < 1 || parts > MAX_POLICY_PARTS || !Number.isSafeInteger(index) || index < 0 || index >= parts
      || payload.length > MAX_PACKET) throw new Error('Invalid shared-vault policy batch');
    if (parts > 1) {
      if (!this.policyIncoming && index === 0) {
        this.policyIncoming = { hash: header.hash, ready: header.ready, parts, payloads: [] };
        this.policyTimer = setTimeout(() => {
          this.close(); this.peer.close('Shared-vault policy batch did not finish in time');
        }, POLICY_BATCH_MS);
        this.policyTimer.unref?.();
      }
      const slot = this.policyIncoming;
      if (!slot || slot.hash !== header.hash || slot.ready !== header.ready || slot.parts !== parts || slot.payloads.length !== index) {
        throw new Error('Shared-vault policy batch arrived out of order');
      }
      slot.payloads.push(Buffer.from(payload));
      if (slot.payloads.length < parts) return;
      payload = slot.payloads; this.policyIncoming = null;
      clearTimeout(this.policyTimer); this.policyTimer = null;
    } else if (this.policyIncoming) throw new Error('Shared-vault policy batch was interrupted');
    this.remote = header.ready ? header.hash : null;
    await this.peer.shared.onPolicy(header, payload, this.peer);
    this.peer.sendReunion?.();
    if (this.remote !== this.peer.shared.permissions?.hash) this.started = null;
    this.announce(); this.digest();
  }

  digest() {
    if (!this.ready || this.started === this.remote) return;
    this.started = this.remote;
    this.peer.indexSynced = false; this.peer.deferred.clear();
    this.peer.full.clear();
    this.send('DIGEST', { policy: this.remote, docs: this.peer.shared.digest() });
    this.peer.emit('ready');
  }

  request(hash) {
    if (!HASH.test(hash)) throw new Error('Invalid policy baseline hash');
    // A fork can retire an in-flight baseline. Do not leave later recovery copies queued behind it.
    if (this.want && !this.#wanted(this.want)) { this.want = null; this.incoming = null; }
    for (const queued of this.requests) if (!this.#wanted(queued)) this.requests.delete(queued);
    // Asked again while still waiting: say it again. A member behind on the policy drops a request for a
    // checkpoint it does not know yet, and nothing else would ever re-ask it (it sends each one once).
    if (this.want === hash) { this.send('BASE_WANT', { hash }); return; }
    if (this.requests.has(hash)) return;
    if (this.requests.size >= 100000) throw new Error('Too many policy baseline requests');
    this.requests.add(hash); this.#next();
  }

  #next() {
    if (this.want || !this.requests.size) return;
    this.want = this.requests.values().next().value; this.requests.delete(this.want);
    this.send('BASE_WANT', { hash: this.want });
  }

  async provide({ hash }) {
    if (!HASH.test(hash)) throw new Error('Invalid policy baseline request');
    if (this.provided.has(hash)) return;
    const bytes = await this.peer.shared.exportBase(hash);
    // Activation and a newly received baseline may retry the same request together.
    // Reserve the response synchronously after the read so only one copy is sent.
    if (this.peer.closed || this.provided.has(hash)) return;
    if (this.peer.shared.permissions?.allowedBase?.(hash) === false && !(this.peer.admission?.creator && this.peer.shared.copyBases?.has(hash))) { this.deferred.delete(hash); return; }
    if (!bytes) {
      if (this.deferred.size >= 100000) throw new Error('Too many unavailable policy baselines requested');
      this.deferred.add(hash);
      // Said explicitly: this computer holds this policy but not that checkpoint's bytes. It is
      // evidence a member can act on, and the difference between "nobody has it" and "a member
      // has not answered yet" — the second must never open a recovery.
      this.send('BASE_NONE', { hash });
      return;
    }
    if (bytes.length > BASE_MAX || stateHash(bytes) !== hash) throw new Error('Invalid local policy baseline');
    if (this.provided.size >= 100000) throw new Error('Too many policy baselines requested');
    this.provided.add(hash);
    this.deferred.delete(hash);
    for (let offset = 0; offset < bytes.length || offset === 0; offset += CHUNK) {
      this.send('BASE_PART', { hash, offset, total: bytes.length }, bytes.subarray(offset, offset + CHUNK));
      if (!bytes.length) break;
    }
  }

  async available(hash = null) {
    for (const requested of hash === null ? [...this.deferred] : [hash]) {
      if (this.peer.closed) return;
      if (this.deferred.has(requested)) await this.provide({ hash: requested });
    }
  }

  async part({ hash, offset, total }, payload) {
    // A completed old-policy transfer can be discarded — unless it is the copy a continuation
    // is adopting, which is not the current policy yet.
    if (!this.#wanted(hash)) return;
    if (hash !== this.want || !HASH.test(hash)) throw new Error('Unrequested policy baseline');
    if (!Number.isSafeInteger(total) || total < 0 || total > BASE_MAX || payload.length > CHUNK) throw new Error('Policy baseline is too large');
    if (!this.incoming) this.incoming = { total, parts: [], received: 0 };
    const slot = this.incoming;
    if (offset !== slot.received || total !== slot.total || slot.received + payload.length > total) throw new Error('Policy baseline arrived out of order');
    slot.parts.push(payload); slot.received += payload.length;
    if (slot.received !== slot.total) return;
    const bytes = Buffer.concat(slot.parts); this.incoming = null; this.want = null;
    if (stateHash(bytes) !== hash) throw new Error('Policy baseline is damaged');
    await this.peer.shared.acceptBase(hash, bytes, this.peer);
    this.#next();
    this.announce(); this.digest();
  }

  close() {
    clearTimeout(this.policyTimer); this.policyTimer = null;
    this.incoming = null; this.policyIncoming = null; this.want = null;
    this.requests.clear(); this.provided.clear(); this.deferred.clear();
  }
}

module.exports = { PeerPolicy, BASE_MAX, MAX_POLICY_PARTS };
