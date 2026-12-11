'use strict';
const path = require('node:path');
const Y = require('yjs');
const { Permissions, MAX_PACKET, MAX_HEADS, packetHash } = require('./permissions');
const { Checkpoints, captureCheckpoint } = require('./checkpoints');
const { signState, verifyAuthor, verifyState, MAX_COVERS } = require('./signedState');
const seqVector = require('./seqVector');
const { serialQueue } = require('./privateFile');
const { validateIndex, validateCapacity, permission } = require('./indexPermissions');
const { activate } = require('./permissionGeneration');
const { transportFor } = require('./areaTransport');
const serving = require('./sealedServing');

const RETRY_MS = 5000, RETRY_MAX_MS = 60000;

class PermissionRuntime {
  constructor(shared) {
    this.shared = shared;
    shared.authority ||= new (require('./authority').Authority)();
    this.changes = serialQueue(); this.work = serialQueue(); this.generations = serialQueue(); this.fetches = serialQueue();
    this.waiters = new Map(); this.closed = false; this.activeHash = null;
    this.permissions = shared.permissions = new Permissions({
      file: path.join(shared.dataDir, shared.id, 'permissions.json'), vaultId: shared.id,
      adminPublicKey: shared.adminPublicKey, adminSecretKey: shared.adminSecretKey,
      device: shared.device, credential: shared.credential, admit: (device, cred) => shared.admit(device, cred),
    });
  }
  async open() {
    this.checkpoints = await new Checkpoints(path.join(this.shared.dataDir, this.shared.id, 'checkpoints')).open();
    await this.permissions.open();
    // Finish a durable recovery intent before any bridge or policy becomes writable.
    const recovery = require('./discontinuity');
    const continuation = await recovery.loadContinuation(this.shared);
    if (continuation && this.permissions.continuation < continuation.cont) {
      await this.permissions.install(continuation.record.packet, {
        cont: continuation.cont, retired: continuation.record.retired,
      });
    }
    if (this.shared.disabled || this.shared.continuationConflict) return this;
    if (!this.permissions.hash && this.shared.adminSecretKey) {
      // Only the creator imports a legacy folder before its first authenticated policy.
      this.shared.makeBridge(); await this.shared.bridge.start();
      await this.shared.bridge.stop();
      validateCapacity(this.shared.docs, { liveOnly: true });
      const cut = await captureCheckpoint(this.shared.docs, this.checkpoints, () => {}, this.shared);
      await this.permissions.accept(this.permissions.make({ cut, locked: false, readOnly: [] }));
    }
    if (this.permissions.hash) {
      const refs = [this.permissions.cut.index, ...Object.values(this.permissions.cut.docs)];
      let cached = true;
      for (const ref of refs) if (!await this.checkpoints.get(ref.hash)) { cached = false; break; }
      if (cached) await this.activate(); else this.kick();
    }
    return this;
  }
  assertCurrent(hash) {
    if (this.closed || this.shared.authorityConflict || this.shared.continuationConflict || hash !== this.permissions.hash) throw new Error('Shared-vault permissions changed during this operation');
  }
  bridgePermissions() {
    const runtime = this;
    return { get hash() { return runtime.permissions.hash; },
      get ready() { return runtime.startingBridge || (runtime.permissions.ready && !runtime.permissions.busy); },
      get locked() { return runtime.permissions.locked; },
      /** A folder strictly inside a folder area: its empty-folder marker would put its name in the clear. */
      insideArea: rel => (runtime.shared.permissions.areas || []).some(a => String(rel).split('\\').join('/').startsWith(`${a.folder}/`)),
      // Not a writer of the folder area it lies in (access taken away): an edit is set aside in recovery, like any read-only file.
      canWrite: id => runtime.startingBridge ? runtime.contentAllowed(id)
        : runtime.permissions.canWrite(id) && runtime.transport.mayWrite(id, runtime.shared.device.publicKey.toString('hex')) && require('./network').canWrite(runtime.shared),
      assertIndexMutation: (paths, opts) => {
        if (!runtime.startingBridge) return runtime.shared.assertPaths(paths, opts);
        for (const rel of paths) {
          const p = permission(runtime.shared, rel, opts, { ready: true, locked: runtime.effectiveLocked() });
          if (!p.allowed) throw new Error(p.reason);
        }
      } };
  }
  effectiveLocked() { return this.permissions.conflicted || [...this.permissions.heads.values()].some(head => head.locked); }
  contentAllowed(id) { return require('./network').canWrite(this.shared) && !this.effectiveLocked() && (!this.permissions.readOnly.has(id) || this.permissions.isAdmin()); }
  flushBootUpdates() {
    const held = this.bootUpdates || []; this.bootUpdates = [];
    for (const [id, update, origin, source] of held) if (source === this.shared.docs) this.localEvent(id, update, origin, source);
  }
  async activate() {
    const hash = this.permissions.hash;
    if (!hash) return;
    return this.generations(async () => {
      this.assertCurrent(hash);
      if (this.activeHash === hash && this.permissions.ready) return;
      await activate(this, hash); this.retryMs = 0;
    });
  }
  kick() {
    if (this.closed || this.shared.disabled || this.shared.authorityConflict || this.shared.continuationConflict || this.permissions.busy || this.permissions.conflicted || !this.permissions.hash) return;
    this.activate().catch(e => {
      if (this.closed || /permissions changed/.test(e.message)) return;
      this.permissions.ready = false;
      this.shared.emit('problem', e); this.shared.emit('permission');
      // Tried again, later each time: a checkpoint no member sent within the wait, a note edited while it
      // was placed. Otherwise only a reconnection or a new policy restarted activation, and with every
      // member already online neither may come.
      if (!this.retry) {
        this.retryMs = Math.min((this.retryMs || RETRY_MS / 2) * 2, RETRY_MAX_MS);
        this.retry = setTimeout(() => { this.retry = null; this.kick(); }, this.retryMs); this.retry.unref?.();
      }
    });
  }
  async onPolicy(header, payload) {
    const parts = Array.isArray(payload) ? payload : [payload];
    if (!parts.length || parts.length > MAX_HEADS || parts.some(part => !Buffer.isBuffer(part) || part.length > MAX_PACKET)) throw new Error('Permission packet is too large');
    if (parts.length === 1 && !parts[0].length) return false;
    let packet;
    try {
      const packets = parts.map(part => JSON.parse(part.toString('utf8')));
      packet = packets[0];
      if (packets.some(part => !part || typeof part !== 'object' || Array.isArray(part)
        || Object.keys(part).length !== 2 || !Object.hasOwn(part, 'roles') || !Object.hasOwn(part, 'heads') || !Array.isArray(part.heads))) throw new Error('Invalid permission packet');
      if (packets.some(part => JSON.stringify(part.roles) !== JSON.stringify(packet.roles))) throw new Error('Inconsistent permission authority');
      if (packets.length > 1) packet = { roles: packet.roles, heads: packets.flatMap(part => part.heads) };
      if (header?.hash && packetHash(packet) !== header.hash) throw new Error('Permission batch does not match its advertised policy');
    } catch { throw new Error('Invalid shared-vault permissions'); }
    const changed = await this.shared.authority.commit(async () => {
      const changed = await this.permissions.accept(packet, { aggregate: parts.length > 1 });
      if (changed) { this.shared.authority.revision++; this.permissions.ready = false; }
      return changed;
    });
    if (changed) {
      this.permissions.busy = false;
      for (const [hash, slot] of this.waiters) if (!this.permissions.allowedBase(hash)) {
        slot.reject(new Error('Shared-vault permissions changed during this operation')); this.waiters.delete(hash);
      }
      this.shared.emit('permission');
      for (const peer of this.shared.peers) peer.sendPolicy();
      this.kick(); // Do not await BASE replies behind this peer's POLICY frame.
    }
    return changed;
  }
  async base(hash) {
    const cached = await this.checkpoints.get(hash);
    if (cached) return cached;
    return this.fetches(async () => {
      const existing = await this.checkpoints.get(hash); if (existing) return existing;
      if (!this.permissions.allowedBase(hash) || this.closed) throw new Error('The permission checkpoint is no longer current');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.waiters.delete(hash); reject(new Error('A member must come online to provide the verified permission checkpoint')); }, 30000);
        this.waiters.set(hash, { resolve: bytes => { clearTimeout(timer); resolve(bytes); }, reject: e => { clearTimeout(timer); reject(e); } });
        this.requestBases();
      });
    });
  }
  requestBases() {
    for (const hash of this.waiters.keys()) {
      // A member held back for a continuation has proved the vault key and is a member: it may
      // be asked for a checkpoint, and it is often the only one that has the copy being adopted.
      for (const peer of this.shared.peers) if ((peer.authed || peer.continuationPending) && !peer.closed) peer.wantBase(hash);
    }
  }
  /**
   * Checkpoints a continuation record names, fetched before that policy is current. Without
   * this a member cannot adopt a continuation whose copy it never held: activation would refuse
   * the very checkpoint the administrator chose, and the vault would stay on the retired branch.
   * Bytes are still content-addressed and hash-checked, and only hashes this computer asked for
   * are accepted (PeerPolicy.part), so nothing unverified becomes a checkpoint.
   */
  async fetchNamed(hashes) {
    for (const hash of hashes) {
      if (await this.checkpoints.get(hash)) continue;
      await this.fetches(async () => {
        if (await this.checkpoints.get(hash)) return null;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            this.waiters.delete(hash);
            reject(new Error('The chosen copy is not available on this computer yet — connect to a member that holds it'));
          }, 30000);
          this.waiters.set(hash, { resolve: (bytes) => { clearTimeout(timer); resolve(bytes); }, reject: (e) => { clearTimeout(timer); reject(e); } });
          this.requestBases();
        });
      });
    }
  }

  /** Whether this checkpoint is one a member is waiting for (allowedBase, or a continuation's). */
  awaiting(hash) { return this.waiters.has(hash); }

  async acceptBase(hash, bytes) {
    if (!this.permissions.allowedBase(hash) && !this.waiters.has(hash)) return false;
    await this.checkpoints.put(bytes, hash);
    const waiter = this.waiters.get(hash);
    waiter?.resolve(bytes); this.waiters.delete(hash);
    for (const peer of this.shared.peers) peer.baseAvailable(hash).catch(e => peer.close(e.message));
    // Activation stops waiting for a checkpoint after 30 s; one that arrives later (a slow member) must
    // start it again, or the vault stays not ready with every checkpoint already on disk.
    if (!waiter && !(this.permissions.ready && this.activeHash === this.permissions.hash)) this.kick();
    return true;
  }
  exportBase(hash) { return this.permissions.allowedBase(hash) || this.shared.copyBases?.has(hash) ? this.checkpoints.get(hash) : null; }
  options() {
    return { vaultId: this.shared.id, policyHash: this.permissions.hash,
      adminPublicKey: this.shared.adminPublicKey, admit: (d, c) => this.shared.admit(d, c),
      canWrite: (id, author) => !this.shared.disabled && this.permissions.ready && !this.permissions.busy
        && (id === 'index' || (this.permissions.canWrite(id, author) && this.transport.mayWrite(id, author) && require('./network').canWrite(this.shared, author))) };
  }
  /** Sealing of area notes at the signing boundary (areaTransport.js). */
  get transport() { return transportFor(this.shared); }
  /** What to sign and send for a note's plain bytes: sealed under its area's key when it lies in one. */
  wire(docId, plain) { return docId === 'index' ? Buffer.from(plain) : this.transport.seal(docId, plain); }
  resetIndex() {
    this.acceptedIndex?.destroy(); this.acceptedIndex = new Y.Doc();
    Y.applyUpdate(this.acceptedIndex, Y.encodeStateAsUpdate(this.shared.docs.index));
  }
  validateIndex(header, payload) { validateIndex(this.shared, payload, { author: header.author, index: this.acceptedIndex }); }
  verifyStateHeader(header) { return verifyAuthor(header, this.options()); }
  sign(docId, bytes, snapshot = false) {
    const stamp = this.permissions.everyone ? this.stamp(docId, snapshot) : {};
    return signState({ vaultId: this.shared.id, policyHash: this.permissions.hash, docId, snapshot,
      device: this.shared.device, credential: this.shared.credential, ...stamp }, bytes);
  }
  /**
   * Where this device's next state stands in its own run for a document (seqVector.js): one after the last it signed, or
   * the highest anyone says it has (`raiseSeq`). A snapshot also covers what the evidence holds, itself included.
   */
  stamp(docId, snapshot) {
    const me = this.shared.device.publicKey.toString('hex'), seqs = (this.seqs ||= new Map());
    const records = this.evidence ? this.evidence.records(docId) : [];
    const seq = Math.max(seqs.get(docId) || 0, seqVector.lastOf(records, me)) + 1;
    seqs.set(docId, seq);
    if (!snapshot) return { seq, covers: {} };
    const covers = { ...seqVector.vectorOf(records), [me]: seq };
    const authors = Object.keys(covers);
    if (authors.length > MAX_COVERS) for (const author of authors.sort((a, b) => covers[a] - covers[b]).slice(0, authors.length - MAX_COVERS)) if (author !== me) delete covers[author];
    return { seq, covers };
  }
  /** A peer holds this device's states up to `n`: a counter that restarted below it must not reuse those numbers. */
  raiseSeq(docId, n) { const seqs = (this.seqs ||= new Map()); if (n > (seqs.get(docId) || 0)) seqs.set(docId, n); }
  async applyState(header, payload, peer, displayOrigin = peer) {
    return this.work(async () => {
      if (!this.permissions.ready || this.permissions.busy || this.closed) return false;
      verifyState(header, payload, this.options());
      const hash = header.policy, docs = this.shared.docs;
      const entry = header.doc === 'index' ? null : docs.entry(header.doc);
      if (header.doc !== 'index' && (entry ? entry.kind !== 'text' || entry.deleted : !docs.sealedArea(header.doc))) return false;
      if (header.doc !== 'index' && (!entry || serving.relayOnly(this.shared, header.doc))) return this.keepSealed(header, payload, peer); // under a key this device lacks, or locked
      // An area note arrives sealed: signed and relayed as ciphertext, opened only by a device holding the area's key.
      const opened = header.doc === 'index' ? { plain: payload } : this.transport.open(header.doc, payload);
      if (opened.opaque) return this.keepSealed(header, payload, peer);
      const plain = opened.plain;
      Y.decodeUpdate(plain); // Never make a malformed update durable in the signed journal.
      const doc = header.doc === 'index' ? docs.index : await docs.text(header.doc);
      if (!this.permissions.ready || this.permissions.busy || hash !== this.permissions.hash) return false;
      this.assertCurrent(hash); verifyState(header, payload, this.options());
      if (!this.shared.roomFor(header.doc, doc, plain)) throw new Error('A shared note is too large');
      if (header.doc === 'index') this.validateIndex(header, payload);
      await this.evidence.remember(header, payload);
      if (!this.permissions.ready || this.permissions.busy || hash !== this.permissions.hash) return false;
      this.assertCurrent(hash); verifyState(header, payload, this.options());
      if (!this.shared.roomFor(header.doc, doc, plain)) throw new Error('A shared note is too large');
      if (header.doc === 'index') this.validateIndex(header, payload);
      return this.shared.authority.commit(() => {
        this.assertCurrent(hash); verifyState(header, payload, this.options());
        if (docs !== this.shared.docs) return false;
        if (!this.shared.roomFor(header.doc, doc, plain)) throw new Error('A shared note is too large');
        if (header.doc === 'index') this.validateIndex(header, payload);
        Y.applyUpdate(doc, plain, { authenticated: true, remote: Boolean(peer) });
        docs.store.restore(header.doc, doc, Boolean(header.snapshot));
        if (header.doc === 'index') Y.applyUpdate(this.acceptedIndex, payload);
        this.publish(header.doc, payload, peer, header, displayOrigin, plain);
        return true;
      });
    });
  }
  /** Ciphertext this device cannot open: kept as signed evidence and passed on, applied nowhere (a non-reader's role). */
  async keepSealed(header, payload, peer) {
    const hash = header.policy;
    await this.evidence.remember(header, payload);
    if (!this.permissions.ready || this.permissions.busy || hash !== this.permissions.hash) return false;
    this.publish(header.doc, payload, peer, header, peer, null);
    return true;
  }
  async applyLocal(docId, payload, origin) {
    const wire = this.wire(docId, payload);
    if (!await this.applyState(this.sign(docId, wire), wire, null, origin)) throw new Error('Shared-vault permissions changed; the edit was not applied');
    return true;
  }
  localEvent(docId, update, origin, source = this.shared.docs) {
    if (origin?.authenticated) return;
    if (!this.permissions.ready || this.permissions.busy || !this.evidence) {
      // A change to the current documents is already in them, and later changes build on it, so it waits
      // for activation (flushBootUpdates). Dropped, every later local index change failed validation
      // ("Incomplete shared file metadata") and the vault never became ready again. A change to an older
      // generation's documents is dropped with them.
      if (!this.closed && source === this.shared.docs) (this.bootUpdates ||= []).push([docId, Buffer.from(update), origin, source]);
      return;
    }
    const hash = this.permissions.hash, plain = Buffer.from(update);
    let payload;
    try { payload = this.wire(docId, plain); } catch (e) { this.shared.emit('problem', e); return; }
    const header = this.sign(docId, payload);
    this.work(async () => {
      if (this.closed || hash !== this.permissions.hash || this.permissions.busy) return;
      verifyState(header, payload, this.options());
      if (docId === 'index') this.validateIndex(header, payload);
      await this.evidence.remember(header, payload);
      if (hash !== this.permissions.hash || this.permissions.busy) return;
      if (docId === 'index') { this.validateIndex(header, payload); Y.applyUpdate(this.acceptedIndex, payload); }
      this.publish(docId, payload, null, header, origin, plain);
    }).catch(e => { this.permissions.ready = false; this.shared.emit('problem', e); this.shared.emit('permission'); });
  }
  /** `payload` is what travels (sealed for an area note); `plain` is the Yjs update listeners get, or null for ciphertext kept unopened. */
  publish(docId, payload, peer, header, origin, plain = payload) {
    // Each signed state is passed on once. Relayed to every other member each time it arrived, a state went round a full
    // mesh for ever: five members sent each other hundreds of copies a second, and everything else queued behind them.
    const seen = (this.relayed ||= new Set());
    const fresh = !header?.hash || !seen.has(header.hash);
    if (header?.hash) { seen.add(header.hash); if (seen.size > 50000) seen.delete(seen.values().next().value); }
    if (fresh) for (const other of this.shared.peers) if (other !== peer) other.queueUpdate(docId, payload, header);
    if (plain) this.shared.emit('doc', docId, plain, origin);
    if (docId === 'index' && peer) {
      const wanted = [...this.shared.docs.live().filter(([, entry]) => entry.kind === 'text').map(([id]) => id), ...this.shared.docs.sealedOnly()];
      for (const id of wanted) {
        if (this.shared.knownIds.has(id)) continue;
        this.shared.knownIds.add(id); peer.requestDoc(id).catch(() => {});
      }
    }
  }
  /** `vector` (seqVector.js) is what the asking device already holds: a device that only relays sends it what it lacks. */
  exportStates(docId, vector = null) {
    return this.work(async () => {
      const hash = this.permissions.hash;
      if (!this.permissions.ready || this.permissions.busy) return [];
      if (vector) this.raiseSeq(docId, vector[this.shared.device.publicKey.toString('hex')] || 0);
      if ((docId === 'index' && !this.permissions.isAdmin())
          || (docId !== 'index' && (!this.permissions.canWrite(docId) || !require('./network').canWrite(this.shared) || serving.relayOnly(this.shared, docId)))) {
        const held = this.evidence.records(docId, hash).filter(record => {
          try { verifyAuthor(record.header, this.options()); return true; } catch { return false; }
        });
        return vector ? seqVector.missingFrom(held, vector) : held;
      }
      const doc = docId === 'index' ? this.shared.docs.index : await this.shared.docs.text(docId);
      this.assertCurrent(hash);
      const payload = this.wire(docId, Y.encodeStateAsUpdate(doc)), header = this.sign(docId, payload, true);
      await this.evidence.replace(docId, hash, [{ header, payload }]); this.assertCurrent(hash);
      return [{ header, payload }];
    });
  }
  change(patch) { return this.changes(() => this.changeNow(patch)); }
  async changeNow(patch) {
    // Explicit administrator resolution can capture the last verified live replica. A fork
    // must not automatically replace that replica with an arbitrary branch checkpoint.
    if ((!this.permissions.ready && !(this.permissions.conflicted && this.activeHash)) || this.permissions.busy) throw new Error('Wait for verified shared-vault permissions');
    if (this.shared.handoverPending && !patch.handover) throw new Error('A handover is in progress. Wait for it to finish.');
    if (!this.permissions.isAdmin() && !patch.handover) throw new Error('Only administrators can change shared-vault permissions');
    const hash = this.permissions.hash;
    const locked = this.permissions.locked;
    const proposed = { locked: patch.locked ?? locked,
      readOnly: patch.readOnly ?? [...this.permissions.readOnly], admins: patch.admins ?? null,
      memberPins: patch.memberPins ?? this.permissions.memberPins, invitesOff: patch.invitesOff ?? this.permissions.invitesOff, memberInvites: patch.memberInvites ?? this.permissions.memberInvites,
      areas: patch.areas ?? this.permissions.areas, everyone: patch.everyone ?? this.permissions.everyone, creator: patch.creator };
    // Reject role/history/manifest limits while the accepted bridge remains active.
    validateCapacity(this.shared.docs, { liveOnly: true });
    this.permissions.make({ ...proposed, cut: this.permissions.cut });
    await this.shared.authority.transition(() => {
      this.assertCurrent(hash);
      this.permissions.busy = true; this.permissions.ready = false; this.shared.emit('permission');
    });
    for (const peer of this.shared.peers) peer.sendPolicy();
    try {
      await this.shared.bridge.stop({ flush: false });
      await this.work(() => {}); this.assertCurrent(hash);
      const cut = await captureCheckpoint(this.shared.docs, this.checkpoints, () => this.assertCurrent(hash), this.shared);
      this.assertCurrent(hash);
      if ([cut.index, ...Object.values(cut.docs)].some(ref => ref.size > this.shared.docs.store.docLimit)) throw new Error('Permission checkpoint exceeds its document limit');
      const packet = this.permissions.make({ ...proposed, cut });
      await this.shared.authority.transition(async () => {
        this.assertCurrent(hash); await this.permissions.accept(packet); this.permissions.busy = false;
      });
      for (const peer of this.shared.peers) peer.sendPolicy();
      await this.activate();
      return { policyHash: this.permissions.hash, locked: this.permissions.locked };
    } catch (e) {
      this.permissions.ready = false; this.permissions.busy = false;
      if (!this.closed && hash === this.permissions.hash) {
        try { await this.activate(); } catch (resumeError) { this.shared.emit('problem', resumeError); }
      }
      this.shared.emit('permission'); throw e;
    }
  }
  permission(rel, opts) { return permission(this.shared, rel, opts); }
  async close() {
    await this.shared.authority.transition(() => { this.closed = true; this.permissions.ready = false; });
    clearTimeout(this.retry);
    for (const slot of this.waiters.values()) slot.reject(new Error('The shared vault closed'));
    this.waiters.clear();
    await this.work(() => {}); await this.generations(() => {}); await this.evidence?.close();
    this.acceptedIndex?.destroy();
  }
}

module.exports = { PermissionRuntime };
