'use strict';
/* Authenticated peer transport. Policy negotiation precedes signed index/note
 * exchange, binary transfer and presence; original author receipts survive relay. */
const EventEmitter = require('node:events');
const Y = require('yjs');
const { encode, FrameReader, MAX_FRAME } = require('./wire');
const { proofFor } = require('./keys');
const { rotationId } = require('./members');
const { DOC_ID } = require('./store');
const { PeerPolicy } = require('./peerPolicy');
const { PeerStates } = require('./peerStates');
const { validHeader } = require('./signedState');
const { askVector, readVector } = require('./seqVector'), serving = require('./sealedServing');
const { sendBlob, receiveBlobPart } = require('./peerBlobs');
const { receiveWorkflow } = require('../workflows/transport');

/** Time to prove the vault key before the connection is dropped. */
const AUTH_MS = 10 * 1000;
/** The largest frame before then: an AUTH is well under 2 KB. */
const PRE_AUTH_FRAME = 72 * 1024; // room for a full creator-signed grant set, which crosses before AUTH
// Authentication and continuation negotiation share the same live connection.
const continuity = require('./peerContinuity'), delegation = require('./delegation');
/** A retired continuation exchanges signed choices, inventories, checkpoints and presence; no documents or policy. */
const HELD_FRAMES = new Set(['REUNION', 'RECOVERY', 'BASE_WANT', 'BASE_PART', 'BASE_NONE', 'AWARENESS', 'ROTATE', 'COPY_REQUEST', 'RECOVERY_COPY', 'GRANT_SET']);

const BATCH_MS = 80;
/**
 * Frames received but not yet handled. Past this, reading stops until the backlog halves: the
 * frames are handled one at a time, and a member who sends faster than this Mac can apply must
 * not make it hold everything sent meanwhile (this has to run on an 8 GB Mac).
 */
const BACKLOG_BYTES = 64 * 1024 * 1024;
const RATE_WINDOW_MS = 10 * 1000;
const RATE_FRAMES = 20000;
const RATE_BYTES = 256 * 1024 * 1024;
const MAX_DIGEST = 100000;

class Peer extends EventEmitter {
  constructor({ conn, shared, remoteKey, handshakeHash, remoteHost = null }) {
    super();
    Object.assign(this, { conn, shared, remoteKey, handshakeHash, remoteHost });
    this.reader = new FrameReader(PRE_AUTH_FRAME);
    this.authed = false;
    this.closed = false;
    this.chain = Promise.resolve();
    this.pending = new Map(); // docId -> updates waiting for the batch
    this.batchTimer = null;
    this.rate = { start: Date.now(), frames: 0, bytes: 0 };
    this.backlog = 0;
    this.paused = false;
    this.sending = new Set(); // `${file}:${hash}` queued or being sent to this member
    this.indexSynced = false;
    this.deferred = new Set(); // notes that differ, synced once the index has
    this.wanted = new Map(); // fileId -> hash we asked this peer for
    this.incoming = new Map(); // fileId -> { hash, total, parts, received }
    this.staleBlobWants = new Set(); // bounded obsolete versions whose in-flight chunks may finish
    this.blobWakeups = new Set();
    this.deferredBlobs = new Map(); // valid requested versions not yet available on this Mac
    this.full = new Set(); // documents this member overfilled: its updates to them are not taken
    // Continuity (discontinuity.js): the generation this connection proved, and the two states in
    // which it is held back until a continuation record is exchanged.
    this.cont = 0;
    this.awaitingContinuation = false; // this member is on a retired continuation
    this.continuationPending = false; // this computer is behind and has asked for the record
    this.policy = new PeerPolicy(this, (type, header, payload) => this.#send(type, header, payload));
    this.states = new PeerStates(this, (type, header, payload) => this.#send(type, header, payload), async (header, payload) => {
      const doc = await this.#doc(header.doc);
      if (doc) await this.#apply(header.doc, doc, payload, header);
    });
  }

  get device() { return this.remoteKey.toString('hex'); }
  start() {
    this.conn.on('data', (chunk) => this.#onData(chunk));
    this.conn.on('close', () => this.close('closed'));
    this.conn.on('end', () => this.close('ended'));
    this.conn.on('error', () => this.close('error'));
    this.authTimer = setTimeout(() => { if (!this.authed) this.close('did not prove the vault key in time'); }, this.shared.authMs ?? AUTH_MS);
    this.authTimer.unref?.();
    this.on('ready',()=>require('./vaultAi').announce(this.shared));
    this.once('close',()=>require('./vaultAi').disconnect(this));
    this.once('close', () => require('./libraryTransfer').disconnect(this));
    this.#sendAuth();
    return this;
  }

  #sendAuth() {
    const proof = proofFor(this.shared.key, this.handshakeHash, this.shared.device.publicKey);
    this.cont = this.shared.continuation || 0; if (this.shared.grantSet) this.sendGrant('GRANT_SET', {}, delegation.payload(this.shared)); if (this.shared.adminPublicKey?.authority?.links.length) this.sendGrant('AUTHORITY', {}, require('./handover').payload(this.shared)); // before AUTH: the other side needs them to read our credential
    this.#send('AUTH', { v: 4, services: 1, grants: 1, authority: 1, workflows: 1, groupHomes: 1, curricula: 1, courseFormat: 4, paths: 2, recoveryCopies: 1, chatVoice: 1, claims: 1, library: 1, cont: this.cont,
      epoch: this.shared.epoch, rotation: this.shared.rotation?.record.epoch === this.shared.epoch ? rotationId(this.shared.rotation) : null,
      proof: proof.toString('hex'), cred: this.shared.credential });
  }

  #onData(chunk) {
    if (this.closed) return;
    const now = Date.now();
    if (now - this.rate.start > RATE_WINDOW_MS) this.rate = { start: now, frames: 0, bytes: 0 };
    this.rate.bytes += chunk.length;
    let frames;
    try { frames = this.reader.push(chunk); } catch (error) { this.close(error.message); return; }
    this.rate.frames += frames.length;
    if (this.rate.frames > RATE_FRAMES || this.rate.bytes > RATE_BYTES) { this.close('too many messages'); return; }
    for (const frame of frames) {
      const size = frame.payload.length + 64;
      this.backlog += size;
      this.chain = this.chain.then(() => (this.closed ? null : this.#handle(frame))).catch((error) => this.close(error.message))
        .finally(() => {
          this.backlog -= size;
          if (this.paused && this.backlog < BACKLOG_BYTES / 2) { this.paused = false; this.conn.resume?.(); }
        });
    }
    if (!this.paused && this.backlog > BACKLOG_BYTES) { this.paused = true; this.conn.pause?.(); }
  }

  async #handle({ type, header, payload }) {
    if (type === 'GRANT_SET' || type === 'GRANT' || type === 'AUTHORITY' || type === 'HANDOVER' || type === 'RECEIPT' || type === 'QUORUM') return delegation.receive(this.shared, payload, this, type, header); // a list is safe before proof: only the creator's signature gives it force
    if (!this.authed) {
      // A member on a newer key moves this Mac on: the change is signed by the creator.
      if (type === 'ROTATE' && this.awaitingRotate) return Promise.resolve(this.shared.onRotate(payload, this)).then(() => this.close('the vault changed key'));
      // Continuity frames carry no vault content: a signed choice of continuation, and what each
      // side holds. They are the only things exchanged while a connection is held back.
      // Adoption is started, not awaited here: it fetches the checkpoints the record names
      // from this very connection, so holding the frame chain for it would wait on frames that
      // can only arrive once this handler returns.
      if (type === 'RECOVERY' && (this.authed || this.continuationPending)) { this.#adoptRecord(payload).catch(() => {}); return null; }
      if (type === 'REUNION' && (this.authed || this.continuationPending)) return this.shared.onReunion(header, this);
      // Held for a continuation, this member has already proved the vault key and been admitted;
      // what it is waiting for is the signed choice. It may fetch the copy it must adopt, and
      // nothing else: no document, no policy, no write.
      if (this.continuationPending) {
        if (type === 'BASE_WANT') return this.policy.provide(header);
        if (type === 'BASE_PART') return this.policy.part(header, payload);
        if (type === 'BASE_NONE') { if (typeof header.hash === 'string') this.shared.noteBaseMissing(header.hash, this); return null; }
      }
      if (type !== 'AUTH') throw new Error('Spoke before proving the vault key');
      return this.#auth(header);
    }
    // A member held on a retired continuation: only the exchange that gets it adopted crosses.
    // Without this its POLICY would be accepted and re-announced, and the announcement would
    // reach a side that has not authenticated yet — which is how a connection died mid-adoption.
    if (this.awaitingContinuation && !HELD_FRAMES.has(type)) return null;
    if (type === 'COPY_REQUEST') { require('./recoveryCopies').request(this, header.incident, (...f) => this.#send(...f)).catch(e => this.shared.emit('problem', e)); return null; }
    if (type === 'RECOVERY_COPY') return require('./recoveryCopies').receive(this, payload);
    if (type === 'POLICY') return this.policy.receive(header, payload);
    if (type === 'BASE_WANT') return this.policy.provide(header);
    if (type === 'BASE_PART') return this.policy.part(header, payload);
    if (type === 'ROTATE') return this.shared.onRotate?.(payload, this);
    if (type === 'AWARENESS') return this.shared.applyAwareness(payload, this);
    if (type === 'STATE_PART' || type === 'UPDATE' || (type === 'SYNC2' && header.done !== true)) {
      const state = validHeader(header.state);
      if (header.doc !== undefined && state.doc !== header.doc) throw new Error('Unsigned shared document');
      // A policy change can overtake content already queued by the authenticated courier.
      // Discard those bytes; the newly agreed policy initiates a fresh digest and catch-up.
      if (!this.policy.ready || state.policy !== this.shared.permissions.hash) return null;
    }
    if (type === 'REUNION' && (this.authed || this.continuationPending)) return this.shared.onReunion(header, this);
    if (type === 'RECOVERY' && (this.authed || this.continuationPending)) { this.#adoptRecord(payload).catch(() => {}); return null; }
    if (type === 'BASE_NONE') {
      if (typeof header.hash === 'string') this.shared.noteBaseMissing(header.hash, this);
      return null;
    }
    if (!this.policy.ready) return null;
    if(type==='SERVICE')return require('./vaultAi').receive(this,header,payload);
    if (type === 'LIB_WANT') return require('./libraryTransfer').serve(this, (...frame) => this.#send(...frame), header);
    if (type === 'LIB_PART') return require('./libraryTransfer').receive(this, header, payload);
    if (type === 'LIB_NONE') return require('./libraryTransfer').none(this, header);
    if (type === 'WORKFLOW') return receiveWorkflow(this, header, payload);
    if (type === 'STATE_PART') return this.states.part(header, payload);
    switch (type) {
      case 'DIGEST':
        if (header.policy !== this.shared.permissions.hash) return null;
        return this.#digest(header.docs);
      case 'SYNC1': {
        if (header.policy !== this.shared.permissions.hash) return null;
        this.syncServing = true;
        try {
          const doc = await this.#doc(header.doc);
          if (doc && this.policy.ready && header.policy === this.shared.permissions.hash) {
            // Original signatures cannot be reconstructed from an arbitrary Yjs difference.
            const states = await this.shared.exportStates(header.doc, readVector(header.vector));
            if (!this.policy.ready || header.policy !== this.shared.permissions.hash) return null;
            for (const state of states) this.states.publish('SYNC2', state.header, state.payload);
            this.#send('SYNC2', { doc: header.doc, done: true, policy: this.shared.permissions.hash });
          }
        } finally {
          this.syncServing = false;
          this.servedAt = Date.now(); // wait until preparation finishes, not just until the request arrived
        }
        return null;
      }
      case 'SYNC2':
      case 'UPDATE': {
        if (type === 'SYNC2' && header.done === true) {
          if (header.policy !== this.shared.permissions.hash) return null;
          if (payload.length) throw new Error('Invalid document completion');
          if (header.doc === 'index') this.#indexReady();
          return null;
        }
        const state = header.state;
        if (!state || (header.doc !== undefined && state.doc !== header.doc)) throw new Error('Unsigned shared document');
        const doc = await this.#doc(state.doc);
        if (doc) await this.#apply(state.doc, doc, payload, state);
        return null;
      }
      case 'BLOB_WANT': return sendBlob(this, (...frame) => this.#send(...frame), header);
      case 'BLOB_PART': return receiveBlobPart(this, header, payload);
      default: return null;
    }
  }

  #auth(header) { return continuity.auth.call(this, header); }
  #adoptRecord(payload) { return continuity.adoptRecord.call(this, payload, () => this.#sendAuth()); }
  continuationMoved(cont) { return continuity.continuationMoved.call(this, cont); }
  continuationAdopted() { return continuity.continuationAdopted.call(this); }
  sendReunion(wantRecord = false) { return continuity.sendReunion.call(this, wantRecord, (...frame) => this.#send(...frame)); }
  wantRecovery() { return continuity.wantRecovery.call(this); }
  requestCopy(incident) { if (this.recoveryCopiesVersion === 1 && this.authed) { this.requestedCopy = incident; this.#send('COPY_REQUEST', { incident }); } }
  sendRecovery(payload) { return continuity.sendRecovery.call(this, payload, (...frame) => this.#send(...frame)); }

  async #digest(docs) {
    if (!docs || typeof docs !== 'object' || Array.isArray(docs)) throw new Error('Bad digest');
    const theirs = Object.entries(docs);
    if (theirs.length > MAX_DIGEST) throw new Error('Digest too large');
    const ours = this.shared.digest();
    for (const id of new Set([...Object.keys(ours), ...theirs.map(([id]) => id)])) {
      if (id === 'index' || !DOC_ID.test(id)) continue;
      if (ours[id] !== docs[id]) this.deferred.add(id);
    }
    if (ours.index !== docs.index) await this.requestDoc('index');
    else this.#indexReady();
  }

  /**
   * A member's update, unless it would grow the document past what loads. Then that document
   * stops taking this member's updates (it is said once) and everything else keeps syncing:
   * dropping the connection would only bring the same update back on every reconnection.
   */
  async #apply(docId, doc, payload, header) {
    // The continuation this connection proved is the one this vault publishes on. Checked at the
    // mutation boundary as well as at authentication: a recovery adopted mid-connection moves the
    // vault on under a connection that was proved against the branch it retired.
    if (this.cont !== (this.shared.continuation || 0)) return false;
    if (!this.policy.ready || header.policy !== this.shared.permissions.hash) return false;
    if (this.full.has(docId)) return;
    if (!this.shared.roomFor(docId, doc, payload)) {
      this.full.add(docId);
      this.shared.emit('problem', new Error('A member sent more than a shared note can hold; that note stopped taking their changes'));
      return;
    }
    try { await this.shared.applyState(header, payload, this); }
    catch (error) {
      if (docId !== 'index' || header.snapshot || error.message !== 'Incomplete shared file metadata is not permitted') throw error;
      // A live delta can overtake its dependencies during catch-up. Never apply or
      // journal incomplete metadata: fetch a verified reconstruction instead.
      if (!this.indexRepairPending) {
        this.indexRepairPending = true; this.indexSynced = false; await this.requestDoc('index');
      }
      return false;
    }
  }

  #indexReady() {
    this.indexRepairPending = false;
    if (this.indexSynced) return;
    this.indexSynced = true;
    this.shared.workflows?.sync(this);
    const ids = [...this.deferred];
    this.deferred.clear();
    for (const id of ids) this.requestDoc(id).catch((error) => this.close(error.message));
  }

  /** Ask for what we lack of a document: our state vector, answered with the difference. */
  async requestDoc(docId) {
    const doc = await this.#doc(docId);
    if (!doc || !this.policy.ready) return;
    const vector = askVector(this.shared, docId); // which signed states are already held, so a relay need not send them all again
    this.#send('SYNC1', { doc: docId, policy: this.shared.permissions.hash, ...(vector ? { vector } : {}) }, Y.encodeStateVector(doc));
  }

  sendWorkflow(op, value) {
    if (this.workflowVersion === 1 && this.policy.ready) this.#send('WORKFLOW',
      { version: 1, op, policy: this.shared.permissions.hash }, Buffer.from(JSON.stringify(value)));
  }

  /** The index, or a note the index lists — never a document a member merely names. */
  async #doc(docId) {
    if (typeof docId !== 'string' || !DOC_ID.test(docId)) throw new Error('Bad document id');
    if (docId === 'index') return this.shared.docs.index;
    if (serving.relayOnly(this.shared, docId)) return serving.stand; // locked: relayed, never loaded
    const entry = this.shared.docs.entry(docId);
    if (!entry && this.shared.docs.sealedArea(docId)) return this.shared.docs.text(docId); // an area note this device cannot read: it relays
    if (!entry || entry.kind !== 'text' || entry.deleted) return null;
    return this.shared.docs.text(docId);
  }

  queueUpdate(docId, update, header) {
    if (!this.policy.ready) return;
    if (!header || header.doc !== docId) throw new Error('Original signed state is required for relaying');
    if (!this.pending.has(docId)) this.pending.set(docId, []);
    this.pending.get(docId).push({ header, payload: Buffer.from(update) });
    if (!this.batchTimer) this.batchTimer = setTimeout(() => this.#flush(), BATCH_MS);
  }

  #flush() {
    this.batchTimer = null;
    const pending = this.pending;
    this.pending = new Map();
    if (!this.policy.ready) return;
    for (const updates of pending.values()) {
      for (const state of updates) this.states.publish('UPDATE', state.header, state.payload);
    }
  }

  sendLibrary(type, header) { if (this.libraryVersion === 1 && this.policy.ready && !this.closed) this.#send(type, header); }
  sendService(op,value){if(this.serviceVersion===1&&this.policy.ready&&!this.closed)this.#send('SERVICE',{op,policy:this.shared.permissions.hash},Buffer.from(JSON.stringify(value)));}
  sendAwareness(bytes) { if (this.authed) this.#send('AWARENESS', {}, bytes); }
  sendGrant(type, header, bytes) { this.#send(type, header, bytes); }
  sendRotation(bytes) { this.#send('ROTATE', {}, bytes); }
  sendPolicy() {
    if (!this.authed || this.awaitingContinuation) return;
    if (!this.shared.permissions.ready || this.shared.permissions.busy || this.shared.permissions.hash !== this.policy.remote) {
      this.pending.clear();
      for (const [file, hash] of this.wanted) this.#staleBlob(file, hash);
      this.wanted.clear(); this.incoming.clear(); this.deferredBlobs.clear();
      clearTimeout(this.batchTimer); this.batchTimer = null;
    }
    this.states.policyChanged(); this.policy.announce();
  }
  /** A member held back for a continuation may still ask for the checkpoint it must adopt. */
  wantBase(hash) { if (this.authed || this.continuationPending) this.policy.request(hash); }
  baseAvailable(hash) { return this.policy.available(hash); }
  async blobAvailable(fileId) {
    const hash = this.deferredBlobs.get(fileId);
    if (!hash) return;
    if (this.sending.has(`${fileId}:${hash}`)) { this.blobWakeups.add(`${fileId}:${hash}`); return; }
    this.deferredBlobs.delete(fileId); // simultaneous provider receipts must not send duplicate chunks
    sendBlob(this, (...frame) => this.#send(...frame), { file: fileId, hash });
  }

  // --- media files ---------------------------------------------------------------------------------

  wantBlob(fileId, hash) {
    if (!this.policy.ready || this.wanted.get(fileId) === hash) return;
    const previous = this.wanted.get(fileId);
    if (previous) this.#staleBlob(fileId, previous);
    this.incoming.delete(fileId);
    this.staleBlobWants.delete(`${fileId}:${hash}`);
    this.wanted.set(fileId, hash);
    this.#send('BLOB_WANT', { file: fileId, hash });
  }

  #staleBlob(file, hash) {
    const key = `${file}:${hash}`;
    this.staleBlobWants.delete(key); this.staleBlobWants.add(key);
    if (this.staleBlobWants.size > 128) this.staleBlobWants.delete(this.staleBlobWants.values().next().value);
  }

  /** False when the connection's buffer is full (wait for 'drain' before sending more bulk). */
  #send(type, header, payload) {
    if (this.closed) return true;
    try { return this.conn.write(encode(type, header, payload)) !== false; } catch (error) { this.close(error.message); return true; }
  }

  close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.batchTimer);
    clearTimeout(this.rotateTimer);
    clearTimeout(this.authTimer);
    clearTimeout(this.continuationTimer);
    this.policy.close();
    this.states.close();
    this.staleBlobWants.clear(); this.wanted.clear(); this.incoming.clear(); this.deferredBlobs.clear(); this.blobWakeups.clear();
    if (this.paused) { this.paused = false; this.conn.resume?.(); }
    this.emit('close', reason);
    try { this.conn.destroy(); } catch { /* already gone */ }
  }
}

module.exports = { Peer };
