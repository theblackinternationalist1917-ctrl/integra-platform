'use strict';
/*
 * A shared vault as documents.
 *
 * The index document lists the files (`fileId → {path, kind, hash, size, deleted}`), the
 * empty folders, and the members: each device's admission credential (`devices`) and its
 * self-signed `{alias, color, lastSeen}` (`members`) — checked by roster.js, never trusted. Each note is its
 * own document holding one Y.Text, so a peer compares and loads only the notes that differ,
 * and a note nobody has touched for a while is unloaded (this has to run on an 8 GB Mac).
 *
 * A file keeps its id across renames, so its history follows it. Deleting leaves a
 * tombstone, so a member who was away does not bring the file back.
 */
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const Y = require('yjs');
const areaSeal = require('./areaSeal');
const { cleanPath, cleanFolder, legacyPath, legacyFolder, portablePath, PATH_POLICY, pathKey } = require('./paths');

const FILE_ID = /^[0-9a-f]{32}$/;
const IDLE_MS = 2 * 60 * 1000;

class VaultDocs extends EventEmitter {
  constructor({ store, vaultId, idleMs = IDLE_MS }) {
    super();
    this.store = store;
    this.vaultId = vaultId;
    this.idleMs = idleMs;
    this.index = new Y.Doc({ guid: vaultId });
    this.files = this.index.getMap('files');
    this.folders = this.index.getMap('folders');
    this.members = this.index.getMap('members');
    this.devices = this.index.getMap('devices'); // admission credentials (roster.js)
    this.texts = new Map(); // fileId -> { doc, used, pins, loading }
    this.idleTimer = null;
    this.closed = false;
    this.pathSeal = null; // { areaOf(path) → area | null, keyFor(areaId, epoch) → key | null }: set by the shared vault (areaTransport.pathSealFor)
  }

  async open() {
    await this.store.hydrate('index', this.index);
    this.index.on('update', (update, origin) => {
      if (origin === 'store') return;
      this.store.append('index', update, this.index, origin).catch((error) => this.emit('error', error));
      this.emit('update', 'index', update, origin);
    });
    this.store.noteState('index', this.index);
    this.idleTimer = setInterval(() => this.unloadIdle(), Math.min(this.idleMs, 60000));
    this.idleTimer.unref?.();
    return this;
  }

  /**
   * A file's stored record. One inside a folder area is sealed (plan 03 §5.4 point 2): it opens only on a device holding
   * the area's key for that epoch, and is null to every other, so non-readers never learn the name.
   */
  rawOf(fileId) {
    const raw = this.files.get(fileId);
    if (!areaSeal.isSealedRecord(raw)) return raw;
    const opened = this.pathSeal && areaSeal.openRecord(this.pathSeal.keyFor, `path:${fileId}`, raw);
    return opened && typeof opened === 'object' && !Array.isArray(opened) ? opened : null;
  }

  /** The area id of a file whose record is sealed (in the clear on the record), or null: how a non-reader still tells a held note from a stranger's. */
  sealedArea(fileId) { const raw = FILE_ID.test(fileId) ? this.files.get(fileId) : null; return areaSeal.isSealedRecord(raw) ? raw.a : null; }
  /** Files whose record is sealed and does not open on this device. */
  sealedOnly() { return [...this.files.keys()].filter((id) => this.sealedArea(id) && !this.rawOf(id)); }

  /** The record as it is stored: sealed when its path lies in an area. Throws when this device lacks that area's key. */
  stored(fileId, record) {
    const area = this.pathSeal?.areaOf(record.path);
    if (!area) return record;
    const key = this.pathSeal.keyFor(area.id, area.epoch);
    if (!key) throw new Error('You do not hold the key for this folder');
    return areaSeal.sealRecord(key, area.id, area.epoch, `path:${fileId}`, record);
  }

  /** Seals the plain records that now lie in an area (written before it existed) when this device holds the key and `mayWrite(path)`. Returns how many. */
  sealPaths(origin = 'local', mayWrite = () => true) {
    if (!this.pathSeal) return 0;
    const work = [];
    for (const [fileId, raw] of this.files) {
      if (!FILE_ID.test(fileId) || !raw || typeof raw !== 'object' || areaSeal.isSealedRecord(raw) || typeof raw.path !== 'string') continue;
      const area = this.pathSeal.areaOf(raw.path);
      if (area && mayWrite(raw.path) && this.pathSeal.keyFor(area.id, area.epoch)) work.push([fileId, raw]);
    }
    if (work.length) this.index.transact(() => { for (const [fileId, raw] of work) this.files.set(fileId, this.stored(fileId, raw)); }, origin);
    return work.length;
  }

  /** A file's entry if it is well formed (anything else, from any member, is ignored). */
  entry(fileId) {
    const raw = this.rawOf(fileId);
    if (!FILE_ID.test(fileId) || !raw || typeof raw !== 'object') return null;
    const path = raw.pathVersion === PATH_POLICY ? cleanPath(raw.path) : raw.pathVersion === undefined ? legacyPath(raw.path) : null;
    if (!path || (raw.kind !== 'text' && raw.kind !== 'blob')) return null;
    const out = { path, kind: raw.kind, deleted: raw.deleted === true };
    if (raw.pathVersion !== undefined) out.pathVersion = raw.pathVersion;
    if (legacyPath(raw.originalPath)) out.originalPath = legacyPath(raw.originalPath);
    if (typeof raw.hash === 'string' && /^[0-9a-f]{64}$/.test(raw.hash)) out.hash = raw.hash;
    if (Number.isSafeInteger(raw.size) && raw.size >= 0) out.size = raw.size;
    return out;
  }

  /** Live files: `[fileId, entry]`, deleted and malformed ones left out. */
  live() {
    const out = [];
    for (const fileId of this.files.keys()) {
      const entry = this.entry(fileId);
      if (entry && !entry.deleted) out.push([fileId, entry]);
    }
    return out;
  }

  /** Every member derives the same representable tree without rewriting file identities. */
  namespace() { return require('./namespace').namespace(this.live(), this.emptyFolders()); }
  layout() { return this.namespace().files; }

  /** `pathKey → fileId` for the current layout. */
  byPath(layout = this.layout()) {
    const out = new Map();
    for (const [fileId, path] of layout) out.set(pathKey(path), fileId);
    return out;
  }

  emptyFolders() {
    return [...this.folders].map(([name, value]) => value?.pathVersion === PATH_POLICY ? cleanFolder(name) : legacyFolder(name)).filter(Boolean);
  }

  pathMigrations() {
    const tree = this.namespace(), result = [...tree.conflicts.values()];
    for (const [raw, rel] of tree.folderPaths) {
      const original = legacyFolder(this.folders.get(raw)?.originalPath) || raw;
      if (original !== rel) result.push({ original, path: rel });
    }
    return result;
  }

  add(path, kind, meta = {}, origin = 'local') {
    const clean = portablePath(path);
    if (!clean) throw new Error(`Not a path a shared vault carries: ${path}`);
    const fileId = crypto.randomBytes(16).toString('hex');
    this.index.transact(() => this.files.set(fileId, this.stored(fileId, { ...meta, path: clean, pathVersion: PATH_POLICY, ...(legacyPath(path) !== clean ? { originalPath: legacyPath(path) } : {}), kind })), origin);
    return fileId;
  }

  update(fileId, patch, origin = 'local') {
    const current = this.rawOf(fileId);
    if (!current) return;
    let next = { ...current, ...patch };
    if (patch.path !== undefined) {
      const safe = portablePath(patch.path); if (!safe) throw new Error('Invalid shared file path');
      delete next.originalPath;
      next = { ...next, path: safe, pathVersion: PATH_POLICY, ...(legacyPath(patch.path) !== safe ? { originalPath: legacyPath(patch.path) } : {}) };
    }
    this.index.transact(() => this.files.set(fileId, this.stored(fileId, next)), origin);
  }

  remove(fileId, origin = 'local') {
    const current = this.rawOf(fileId);
    if (!current || current.deleted) return;
    this.index.transact(() => this.files.set(fileId, this.stored(fileId, { ...current, deleted: true })), origin);
  }

  /** A note's document, loaded from this Mac on first use. */
  async text(fileId) {
    if (!FILE_ID.test(fileId)) throw new Error('Invalid file id');
    let slot = this.texts.get(fileId);
    if (!slot) {
      const doc = new Y.Doc({ guid: fileId });
      slot = { doc, used: Date.now(), pins: 0, loading: null };
      this.texts.set(fileId, slot);
      slot.loading = this.store.hydrate(fileId, doc).then(() => {
        doc.on('update', (update, origin) => {
          if (origin === 'store') return;
          slot.used = Date.now();
          this.store.append(fileId, update, doc, origin).catch((error) => this.emit('error', error));
          this.emit('update', fileId, update, origin);
        });
        this.store.noteState(fileId, doc);
        slot.ready = true;
      }, (error) => { if (this.texts.get(fileId) === slot) this.texts.delete(fileId); throw error; }); // a log that cannot be opened now may be later
    }
    await slot.loading;
    slot.used = Date.now();
    return slot.doc;
  }

  loaded(fileId) { return this.texts.get(fileId)?.doc || null; }

  /** A note's document once its stored history is in it (null while loading, or if that failed). */
  ready(fileId) { const slot = this.texts.get(fileId); return slot?.ready ? slot.doc : null; }

  /** Held open (an editor shows it): never unloaded while pinned. */
  pin(fileId) { const slot = this.texts.get(fileId); if (slot) slot.pins += 1; }
  unpin(fileId) { const slot = this.texts.get(fileId); if (slot) { slot.pins = Math.max(0, slot.pins - 1); slot.used = Date.now(); } }

  unloadIdle(now = Date.now()) {
    for (const [fileId, slot] of this.texts) {
      if (slot.pins || now - slot.used < this.idleMs) continue;
      this.texts.delete(fileId);
      this.emit('unload', fileId);
      slot.loading.then(() => slot.doc.destroy());
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.idleTimer);
    await Promise.all([...this.texts.values()].map((slot) => slot.loading));
    await this.store.close();
    for (const slot of this.texts.values()) slot.doc.destroy();
    this.texts.clear();
    this.index.destroy();
  }
}

module.exports = { VaultDocs, FILE_ID };
