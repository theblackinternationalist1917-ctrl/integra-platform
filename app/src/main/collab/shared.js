'use strict';
/*
 * One shared vault on this Mac: its documents, its folder bridge, its presence, and the
 * members it is connected to. The network (swarm.js) hands it connections; it hands every
 * change on to every connected member except the one it came from — so members who
 * cannot reach each other directly still sync through whoever they can both reach. Yjs
 * reports nothing for an update it already has, so the relaying stops by itself.
 */
const EventEmitter = require('node:events');
const { Authority } = require('./authority');
const { documentState, EMPTY } = require('./documentState');
const path = require('node:path');
const { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } = require('y-protocols/awareness');
const { Vault } = require('../vault');
const Y = require('yjs');
const decoding = require('lib0/decoding');
const { DocStore } = require('./store');
const { VaultDocs } = require('./docs');
const { Bridge } = require('./bridge');
const { Peer } = require('./peer');
const { cleanName, sealFor } = require('./keys');
const { encodeRotation, readRotation, openRotation, hasBox, rotationId } = require('./members');
const { Roster } = require('./roster');
const { readFaces, writeFace } = require('./faces');
const { readPrivateJson, writePrivateJson } = require('./privateFile');
const { PermissionRuntime } = require('./permissionRuntime');
const { WorkflowRuntime } = require('../workflows/runtime');
const reports = require('./sharedContinuity');

/** Members connected at once. */
const MAX_PEERS = 64;
/**
 * Connections still to prove themselves, in all and from one address. Kept apart from
 * members' slots, so strangers who find the topic cannot crowd members out; each also has
 * only seconds to prove itself (peer.js).
 */
const MAX_PENDING = 16;
const PENDING_PER_HOST = 4;
/** People present at once (presence), the bytes of one presence update, and the people it may name. */
const MAX_PRESENT = 256;
/** The saved key change: its record (members.js MAX_RECORD) and up to 10,000 known devices. */
const ROTATION_BYTES = 8 * 1024 * 1024;
const PRESENCE_BYTES = 64 * 1024;
const PRESENCE_CLIENTS = 32;

/** The client ids a presence update names, or null when it is too large or malformed. */
function presenceClients(bytes) {
  if (!bytes || bytes.length > PRESENCE_BYTES) return null;
  try {
    const decoder = decoding.createDecoder(bytes), count = decoding.readVarUint(decoder), out = [];
    if (count > PRESENCE_CLIENTS) return null;
    for (let i = 0; i < count; i += 1) { out.push(decoding.readVarUint(decoder)); decoding.readVarUint(decoder); decoding.readVarString(decoder); }
    return out;
  } catch { return null; }
}

class SharedVault extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.id           the vault id (keys.vaultIdFor(admin public key))
   * @param {string} o.root         the folder
   * @param {string} o.dataDir      userData/collab
   * @param {Buffer} o.key          this epoch's vault key
   * @param {number} o.epoch
   * @param {{publicKey: Buffer, secretKey: Buffer}} o.device
   * @param {object} o.credential   this device's admission (admission.js)
   */
  constructor({ id, root, dataDir, key, epoch, previous = [], adminPublicKey, adminSecretKey = null, secrets = null, device, credential, trash, sweepMs, makeVault, authMs, docLimit }) {
    super();
    Object.assign(this, { id, root, dataDir, key, epoch, adminPublicKey, adminSecretKey, secrets, device, credential, trash, sweepMs, authMs, docLimit });
    this.previousKeys = new Map(previous.map((p) => [p.epoch, p.key]));
    this.rotation = null; // the latest signed key change, to hand to members still on an old key
    this.knewAtRotation = new Set(); // the devices this computer knew when it took that change (rotationFor)
    this.makeVault = makeVault || (() => new Vault({ hideOwnWrites: false }));
    this.authority = new Authority();
    this.compatibilityProblems = new Map();
    this.peers = new Set();
    this.knownIds = new Set();
    this.blobWants = new Map(); // fileId -> hash still to fetch
    // Durable continuation state and bounded peer reports.
    this.continuation = 0;
    this.recoveryRecord = null;
    this.retiredBranches = [];
    this.reunionReports = new Map(); // device -> the report that member sent
    this.baseMissing = new Set(); // checkpoint hashes a member said it does not hold
    this.incident = null;
    this.on('doc',id=>{if(id==='index'&&require('./voice').hasVoice(this.docs?.index))for(const peer of this.peers)if(peer.authed&&peer.chatVoiceVersion!==1){peer.upgradeNeeded=true;peer.close('Update Integra to receive voice notes');}});
    this.on('doc',id=>{const ix=this.docs?.index;if(id!=='index'||!ix)return;for(const [root,flag,say] of [['claims','claimsVersion','Update Integra to join groups by invite code']])if(ix.share.has(root)&&ix.getMap(root).size)for(const peer of this.peers)if(peer.authed&&peer[flag]!==1){peer.upgradeNeeded=true;peer.close(say);}});
  }

  async open() {
    this.vault = this.makeVault();
    await this.vault.open(this.root);
    this.store = await new DocStore(path.join(this.dataDir, this.id), { docLimit: this.docLimit }).open();
    this.docs = Object.assign(await new VaultDocs({ store: this.store, vaultId: this.id }).open(), { pathSeal: require('./areaTransport').pathSealFor(this) });
    require('./logSeal').attach(this); await require('./handover').load(this);
    await require('./delegation').load(this);
    this.roster = await new Roster({ onLearn: () => this.retryAnnounce(), grantSet: this.grantSet, docs: this.docs, vaultId: this.id, adminPublicKey: this.adminPublicKey, dir: path.join(this.dataDir, this.id), onProblem: error => this.emit('problem', error) }).open();
    await this.#loadRotation();
    this.bindDocuments();
    this.runtime = new PermissionRuntime(this);
    await require('./discontinuity').loadIncident(this);
    await this.runtime.open(); await require('./handover').settle(this).catch(() => {}); // finish a handover a crash interrupted
    const ack = (await readPrivateJson(path.join(this.dataDir, this.id, 'recovery', 'access.json'), 'verified recovery access')).cont;
    this.accessAcknowledged = Number.isSafeInteger(ack) && ack >= 0 && ack <= this.continuation ? ack : 0;
    this.workflows = await new WorkflowRuntime(this).open();
    await require('./rotationState').loadConflict(this); this.atRest = require('./areaAtRest').wireAtRest(this); this.snapshots = require('./snapshots').start(this);
    return this;
  }

  bindDocuments() {
    this.awareness?.destroy();
    this.knownIds = new Set(this.docs.files.keys());
    this.awareness = new Awareness(this.docs.index);
    this.awareness.setLocalState(null); // this process is not a person; renderers are
    this.awareness.on('update', ({ added, updated, removed }, origin) => this.#onAwareness([...added, ...updated, ...removed], origin));
    const docs = this.docs; // which generation's documents an update is to (permissionRuntime.localEvent)
    docs.on('update', (docId, update, origin) => this.runtime?.localEvent(docId, update, origin, docs));
    this.docs.on('error', (error) => this.emit('problem', error));
  }

  makeBridge(permissions = null, recover = null) {
    this.bridge = new Bridge({
      docs: this.docs, store: this.store, vault: this.vault, trash: this.trash, localDir: path.join(this.dataDir, this.id), sweepMs: this.sweepMs,
      permissions, recover,
      onBlobNeeded: (fileId, entry) => this.#wantBlob(fileId, entry.hash),
      onSuperseded: (...a) => require('./supersede').note(this, ...a),
      onBlobReady: fileId => { for (const peer of this.peers) peer.blobAvailable(fileId).catch(e => peer.close(e.message)); },
      onError: (error) => this.emit('problem', error),
      onNotShared: () => this.emit('notShared'),
    });
    return this.bridge;
  }

  onPolicy(...args) { return this.runtime.onPolicy(...args); }
  exportBase(...args) { return this.runtime.exportBase(...args); }
  acceptBase(...args) { return this.runtime.acceptBase(...args); }
  exportStates(...args) { return this.runtime.exportStates(...args); }
  verifyStateHeader(...args) { return this.runtime.verifyStateHeader(...args); }
  applyState(...args) { return this.runtime.applyState(...args); }
  applyLocal(...args) { return this.runtime.applyLocal(...args); }
  changePermissions(...args) { return this.runtime.change(...args); }
  permission(...args) { return this.runtime.permission(...args); }
  assertPaths(paths, options = {}) {
    for (const name of paths) {
      const p = this.permission(name, options);
      if (!p.allowed) throw new Error(p.reason || 'This shared file is read only');
    }
  }
  canAuthenticate(peer) { return [...this.peers].filter(p => p !== peer && p.authed).length < MAX_PEERS; }

  /**
   * Each document's state hash, for a new connection to compare. Documents in memory are hashed
   * as they are now: the saved hashes trail them while their writes are queued, and a change made
   * in that moment would otherwise look already shared — and, never sent, hold up every later
   * edit to that note on the other side. A note still loading keeps its saved hash: hashed half
   * loaded it would look empty, and match a member who wrongly holds it empty.
   */
  digest() {
    const out = require('./sealedServing').engaged(this) ? {} : this.store.digest(); // locked: no note state, so members ask for what they have and send theirs by seq vector
    out.index = this.store.lost.has('index') ? EMPTY : documentState(this.docs.index);
    for (const fileId of this.docs.texts.keys()) {
      const doc = this.docs.ready(fileId);
      if (doc) out[fileId] = this.store.lost.has(fileId) ? EMPTY : documentState(doc);
    }
    return out;
  }

  /** Check and apply stay in one synchronous step in Peer. Pending Yjs structs and deletes
   * do not emit updates, so log bytes alone cannot account for the state they retain.
   * The cheap path uses a conservative log bound. Near the cap, or with pending state,
   * stage the resulting document, including deletion GC, before mutating the live one. */
  roomFor(docId, doc, update) {
    if (!doc.store.pendingStructs && !doc.store.pendingDs && this.store.canGrow(docId, update.length)) return true;
    const staged = new Y.Doc({ gc: doc.gc });
    try {
      Y.applyUpdate(staged, Y.encodeStateAsUpdate(doc));
      Y.applyUpdate(staged, update);
      return Y.encodeStateAsUpdate(staged).length <= this.store.docLimit;
    } finally { staged.destroy(); }
  }
  keyFor(epoch) { return epoch === this.epoch ? this.key : this.previousKeys.get(epoch) || null; }

  // --- key changes (members.js) ------------------------------------------------------------------

  get #rotationFile() { return path.join(this.dataDir, this.id, 'rotation.json'); }

  async #loadRotation() {
    const saved = await readPrivateJson(this.#rotationFile, 'shared-vault key change', ROTATION_BYTES).catch(() => ({}));
    if (!saved.payload) return;
    try {
      this.rotation = readRotation(Buffer.from(saved.payload, 'base64'), this.adminPublicKey, this.id, require('./delegation').authority(this));
      this.knewAtRotation = new Set(Array.isArray(saved.known) ? saved.known.filter((d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d)) : []);
      this.savedRotationId = rotationId(this.rotation);
      this.roster.revoke(this.rotation.record);
      const me = this.device.publicKey.toString('hex');
      if (this.roster.isRevoked(me, this.credential?.t)) this.disabled = 'removed';
    } catch { this.rotation = null; }
  }

  // --- who may connect (admission.js, roster.js) ---------------------------------------------------

  /** `{ticket, creator, revoked}` when a connection's credential admits its device, else null. */
  admit(device, cred) {
    const admitted = this.roster.admit(device, cred);
    if (!admitted) return null;
    const hex = device.toString('hex'), revoked = this.roster.isRevoked(hex, admitted.ticket);
    if (!revoked && !this.roster.roomFor(hex, admitted)) return null;
    return { ...admitted, revoked };
  }

  /** A device that has proved itself: known from now on, and listed if the index lost it. */
  remember(device, cred) { this.roster.remember(device, cred); }

  /**
   * What to give a member still on an old key: the signed change, holding their box if the
   * creator gave them one. `admitted` (the device, and the ticket its credential names) is passed
   * only for a member peer.js found admitted and unrevoked. One the creator's record missed —
   * they joined while the creator was away — is handed this computer's copy of the key, sealed
   * to them (members.js), so they catch up by themselves instead of needing a new invite.
   *
   * Only a device this computer already knew as a member when it took the change: a key change
   * also retires invite links not yet used ("old invite links stop working"), and a device that
   * first turns up afterwards, on such a link, still needs a new one.
   */
  rotationFor(admitted = null) {
    if (!this.rotation) return null;
    const hex = admitted?.device?.toString('hex');
    const handoff = hex && !this.disabled && this.rotation.record.epoch === this.epoch && !hasBox(this.rotation, hex)
      && this.knewAtRotation.has(hex) && !this.roster.isRevoked(hex, admitted.ticket) ? sealFor(this.key, admitted.device) : null;
    return encodeRotation(this.rotation, handoff);
  }

  /** A key change from a member. Moves this Mac on if it holds a box for it. */
  onRotate(payload) { return require('./rotationState').receive(this, payload); }

  /** Keep a signed key change on this computer (before telling anyone, for one this computer makes). */
  async saveRotation(parsed) {
    const identity = rotationId(parsed);
    const known = identity === this.savedRotationId ? this.knewAtRotation : new Set(this.roster.known.keys());
    await writePrivateJson(this.#rotationFile, { payload: encodeRotation(parsed, parsed.handoff ? Buffer.from(parsed.handoff, 'base64') : null).toString('base64'), known: [...known] }, ROTATION_BYTES);
    this.knewAtRotation = known; this.savedRotationId = identity;
  }

  /** Switch to a new key (the service has saved it): every connection re-proves on the new one. */
  applyRotation(change) { return require('./rotationState').apply(this, change); }

  /** Tell every connected member about a key change (they are still on the old key). */
  broadcastRotation(parsed) {
    const payload = encodeRotation(parsed);
    for (const peer of this.peers) if (peer.authed) peer.sendRotation(payload);
  }

  /** A connection whose Noise handshake is done; the peer proves the vault key next. */
  attach(conn, { remoteKey, handshakeHash, remoteHost = null }) {
    if (this.disabled || this.stopping) { conn.destroy(); return null; }
    const pending = [...this.peers].filter((p) => !p.authed);
    const full = this.peers.size - pending.length >= MAX_PEERS || pending.length >= MAX_PENDING
      || (remoteHost && pending.filter((p) => p.remoteHost === remoteHost).length >= PENDING_PER_HOST);
    if (full) { conn.destroy(); return null; }
    const peer = new Peer({ conn, shared: this, remoteKey, handshakeHash, remoteHost });
    this.peers.add(peer);
    peer.on('authed', () => { this.compatibilityProblems.delete(peer.device); this.runtime.requestBases(); if (!this.permissions.ready) this.runtime.kick(); this.emit('peers'); });
    peer.on('ready', () => {
      this.workflows?.sync(peer);
      for (const [fileId, hash] of this.blobWants) peer.wantBlob(fileId, hash);
      // Everyone present, for the newcomer: our view of the room.
      const clients = [...this.awareness.getStates().keys()].filter((c) => c !== this.awareness.clientID);
      if (clients.length) peer.sendAwareness(encodeAwarenessUpdate(this.awareness, clients));
      this.emit('peers');
    });
    peer.on('blob', (fileId) => {
      this.blobWants.delete(fileId);
      for (const other of this.peers) other.blobAvailable(fileId).catch(e => other.close(e.message));
    });
    peer.on('refused', (epoch) => this.emit('refused', peer, epoch));
    peer.on('close', (reason) => {
      if (peer.upgradeNeeded) { this.compatibilityProblems.set(peer.device, reason); this.emit('problem', new Error(reason)); }
      this.peers.delete(peer); this.emit('peers', reason);
    });
    return peer.start();
  }

  /** Connected members' device keys (hex), each once. */
  online() {
    return [...new Set([...this.peers].filter((p) => p.authed).map((p) => p.device))];
  }

  #wantBlob(fileId, hash) {
    if (!hash) return;
    this.blobWants.set(fileId, hash);
    for (const peer of this.peers) if (peer.authed) peer.wantBlob(fileId, hash);
  }

  // --- presence ---------------------------------------------------------------------------------

  /**
   * Presence bytes from a member or from this Mac's editor; relayed onwards by #onAwareness. Bounded:
   * presence is relayed to everyone and drawn in the window, so a member cannot fill either with
   * made-up people — at most MAX_PRESENT at once, and an update naming too many is dropped whole.
   */
  applyAwareness(bytes, origin) {
    const clients = presenceClients(bytes);
    if (!clients) return;
    const states = this.awareness.getStates();
    if (states.size + clients.filter((c) => !states.has(c)).length > MAX_PRESENT) return;
    applyAwarenessUpdate(this.awareness, bytes, origin);
  }

  #onAwareness(clients, origin) {
    const changed = clients.filter((c) => c !== this.awareness.clientID);
    if (!changed.length) return;
    const bytes = encodeAwarenessUpdate(this.awareness, changed);
    for (const peer of this.peers) if (peer !== origin) peer.sendAwareness(bytes);
    this.emit('awareness', bytes, origin);
  }

  /** Who is here: `[{ alias, color, note }]` from every live presence but this Mac's own. */
  presence(ownClients = new Set()) {
    const out = [];
    for (const [client, state] of this.awareness.getStates()) {
      if (client === this.awareness.clientID || ownClients.has(client) || !state?.user) continue;
      out.push({ client, alias: cleanName(state.user.name), color: String(state.user.color || ''), note: typeof state.note === 'string' ? state.note : null });
    }
    return out;
  }

  // --- members ------------------------------------------------------------------------------------

  retryAnnounce() { const d = this.deferredAnnounce; this.deferredAnnounce = null; if (d) this.announce(d.alias, d.color); }
  /** Whether `via` is a member this vault lists: any member may vouch for an invitation (admission.js). */
  get vouch() { return (via) => Boolean(this.roster?.vouches(via)); }

  /** This device in the members list: its credential, and its alias and colour, signed. */
  announce(alias, color) {
    if (this.runtime) this.runtime.alias = { name: alias, color };
    // A device that joined through a member's invite cannot be read by anyone — itself included — until
    // it knows that member, so it says nothing until then (retryAnnounce).
    if (typeof this.credential?.via === 'string' && !this.roster.admit(this.device.publicKey, this.credential)) { this.deferredAnnounce = { alias, color }; return; }
    this.roster.announce(this.device, this.credential, { alias, color });
  }

  /**
   * This device's picture (faces.js; '' for none), written into the index once the vault's
   * permissions are ready and it is not locked, and looked at again whenever they change — so a
   * picture chosen during lockdown goes out when it lifts. Written only when it differs.
   */
  showFace(face) {
    this.face = face;
    if (!this.watchingFace) { this.watchingFace = true; this.on('permission', () => this.#writeFace()); }
    this.#writeFace();
  }

  #writeFace() {
    const p = this.permissions;
    if (typeof this.face !== 'string' || this.disabled || !p?.ready || p.busy || p.locked || !this.docs?.index) return;
    try { writeFace(this.docs.index, this.id, this.device, this.face); } catch (error) { this.emit('problem', error); }
  }

  /**
   * Everyone admitted and not removed, one row per device: `invite` is the ticket they joined
   * with (null for the creator), so the window can show a person's devices together; `face` is
   * the picture that device signed for itself (base64), or ''.
   */
  members() {
    const online = new Set(this.online());
    const me = this.device.publicKey.toString('hex');
    const faces = readFaces(this.docs.index, this.id);
    return this.roster.list().map((m) => ({
      device: m.device, alias: m.alias || 'Someone', color: Number.isInteger(m.color) ? m.color : 0,
      lastSeen: Number.isFinite(m.lastSeen) ? m.lastSeen : 0, online: online.has(m.device), you: m.device === me,
      creator: m.creator, invite: m.ticket, administrator: Boolean(this.permissions?.isAdmin(m.device)), manager: require('./grantIssue').has(this, m.device, 'administer'), replica: require('./receipts').replica(this, m.device), face: faces.get(m.device) || '',
    }));
  }

  reunion() { return reports.reunion.call(this); }
  onReunion(header, peer) { return reports.onReunion.call(this, header, peer); }
  noteBaseMissing(hash, peer) { return reports.noteBaseMissing.call(this, hash, peer); }
  onRecoveryRecord(payload) { return reports.onRecoveryRecord.call(this, payload); }
  recoveryPayload() { return reports.recoveryPayload.call(this); }
  adoptContinuation(record) { return reports.adoptContinuation.call(this, record); }
  continuity() { return reports.continuity.call(this); }

  async close() {
    this.stopping = true;
    await Promise.allSettled([this.acknowledgingAccess, this.resolvingAccess]);
    for (const peer of this.peers) peer.close('leaving');
    this.peers.clear();
    await this.bridge?.stop({ flush: false });
    this.snapshots?.stop(); await this.runtime?.close();
    await this.workflows?.close();
    this.awareness?.destroy();
    await this.roster?.close();
    await this.docs?.close();
    await this.vault?.close();
  }
}

module.exports = { SharedVault };
