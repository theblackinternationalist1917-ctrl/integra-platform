'use strict';
/*
 * Where a shared vault's documents live on this Mac: one append-only log per document in
 * userData/collab/<vaultId>/docs/, each record a length-prefixed Yjs update. Appending is
 * cheap and crash-safe (a torn last record is dropped on load); a log that has grown is
 * rewritten as one merged update.
 *
 * Beside the logs, `manifest.json` records, for every document, a hash of its complete state
 * (so meeting a peer does not mean loading every note to compare) and, for every file, the
 * path and content hash last synced with the folder (so changes made while Integra was
 * closed are noticed on the next start).
 */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openNoFollow } = require('../noFollow');
const { documentState, EMPTY, LEGACY_EMPTY } = require('./documentState');
const Y = require('yjs');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');

const DOC_ID = /^(index|[0-9a-f]{32})$/;
const SEALED = 0x80000000; // set in a record's length prefix when its bytes are sealed (logSeal.js); a plain length never reaches it
const LOG_LIMIT = 64 * 1024 * 1024;
/**
 * The most a document may hold before members' updates to it are refused. Well under the log
 * limit, so a document that reached it still loads; a 4 MiB note is far below it. It is the
 * document that is measured — candidate state checked (shared.js `roomFor`), so history alone
 * never reaches it. Without it, one member could grow the index past what loads, and the vault
 * would stop opening on every Mac.
 */
const DOC_LIMIT = 32 * 1024 * 1024;
const COMPACT_AT = 512 * 1024;
const COMPACT_RECORDS = 400;
/** Two short records per file: room for tens of thousands of notes. */
const MANIFEST_BYTES = 16 * 1024 * 1024;

const hashOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
// EMPTY includes deletion state; legacy empty manifests remain readable.

class DocStore {
  constructor(dir, { docLimit = DOC_LIMIT, baseline = null } = {}) {
    this.dir = dir;
    this.docLimit = docLimit;
    this.baseline = baseline;
    this.docsDir = path.join(dir, 'docs');
    this.manifestFile = path.join(dir, 'manifest.json');
    this.manifest = this.#manifestOf({});
    this.rest = null; // the sealed `synced` and `folders` as read from disk, until this computer can open them
    this.expected = new Map(); this.previousSynced = new Map();
    this.lost = new Set(); // documents whose history this computer lost, until a member sends it
    this.records = new Map(); // docId -> records appended since the last compaction
    this.sizes = new Map(); // docId -> bytes in its log
    this.compacted = new Map(); // docId -> bytes in its log when last compacted (or loaded as one record)
    this.serial = new Map(); // docId -> queue, so appends and compactions never interleave
    this.sealer = null; // logSeal.js: seals note logs once the vault has the Everyone scope
    this.plain = new Map(); // docId -> plain records in its log when loaded
    this.manifestTimer = null;
    this.manifestQueue = serialQueue();
  }

  async open() {
    await fs.mkdir(this.docsDir, { recursive: true, mode: 0o700 });
    const data = await readPrivateJson(this.manifestFile, 'shared-vault manifest', MANIFEST_BYTES);
    this.manifest = this.#manifestOf(data);
    this.rest = data.sealed && typeof data.sealed === 'object' ? data.sealed : null;
    // A document whose log is gone while the manifest still records a state for it: its history was
    // lost on this computer (a log deleted, a crash). Advertised as empty, so members send it again;
    // until one does, the bridge leaves its file as it is (bridgeHistory.js). What the folder and
    // the document last agreed on is forgotten too, so whatever the file holds that the members'
    // history does not is kept as a conflicted copy when that history arrives.
    this.lost = new Set(); this.expected.clear(); this.previousSynced.clear();
    for (const [docId, missing] of Object.entries(this.manifest.lost)) {
      if (!DOC_ID.test(docId) || typeof missing?.expected !== 'string') continue;
      this.lost.add(docId); this.expected.set(docId, missing.expected);
      if (missing.agreed) this.previousSynced.set(docId, missing.agreed);
      this.manifest.docs[docId] = EMPTY;
    }
    for (const [docId, digest] of Object.entries(this.manifest.docs)) {
      if (digest === EMPTY || digest === LEGACY_EMPTY || !DOC_ID.test(docId)) continue;
      const gone = await fs.lstat(this.#file(docId)).then(() => false, (error) => error.code === 'ENOENT');
      if (!gone) continue;
      this.expected.set(docId, digest);
      if (this.manifest.synced[docId]) this.previousSynced.set(docId, this.manifest.synced[docId]);
      this.lost.add(docId); this.manifest.docs[docId] = EMPTY;
      this.manifest.lost[docId] = { expected: digest, agreed: this.previousSynced.get(docId) || null };
      if (this.manifest.synced[docId]) this.manifest.synced[docId] = { ...this.manifest.synced[docId], hash: null, sv: null };
    }
    await this.#upgradeSummaries();
    if (this.lost.size) this.#saveSoon();
    return this;
  }

  /** Upgrade cached vector-only summaries before peers can compare unloaded notes. */
  async #upgradeSummaries() {
    for (const [docId, digest] of Object.entries(this.manifest.docs)) {
      if (!DOC_ID.test(docId) || this.lost.has(docId) || typeof digest !== 'string' || digest.startsWith('state2:')) continue;
      const doc = new Y.Doc();
      try {
        const updates = await this.load(docId);
        if (!updates.length && digest !== LEGACY_EMPTY) throw new Error('Missing legacy document state');
        for (const update of updates) Y.applyUpdate(doc, update, 'store');
        if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('Incomplete legacy document state');
        this.manifest.docs[docId] = documentState(doc);
      } catch {
        this.lost.add(docId); this.expected.set(docId, digest);
        if (this.manifest.synced[docId]) this.previousSynced.set(docId, this.manifest.synced[docId]);
        this.manifest.lost[docId] = { expected: digest, agreed: this.previousSynced.get(docId) || null };
        this.manifest.docs[docId] = EMPTY;
        if (this.manifest.synced[docId]) this.manifest.synced[docId] = { ...this.manifest.synced[docId], hash: null, sv: null };
      } finally { doc.destroy(); }
      this.#saveSoon();
    }
  }

  #file(docId) {
    if (!DOC_ID.test(docId)) throw new Error('Invalid document id');
    return path.join(this.docsDir, `${docId}.ylog`);
  }

  #queue(docId) {
    if (!this.serial.has(docId)) this.serial.set(docId, serialQueue());
    return this.serial.get(docId);
  }

  /**
   * Every stored update of a document, in order; a torn final record is ignored. After its pending
   * appends: a note unloaded and opened again at once otherwise came back without its last edit, while
   * the manifest already said it had it — so neither the folder nor the members ever sent it again.
   */
  load(docId) { return this.#queue(docId)(() => this.#load(docId)); }

  async #load(docId) {
    let handle;
    try {
      handle = await openNoFollow(this.#file(docId), constants.O_RDONLY);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > LOG_LIMIT) throw new Error('A shared-vault document log is not usable');
      const raw = await handle.readFile();
      const updates = [];
      let at = 0, plain = 0;
      while (at + 4 <= raw.length) {
        const prefix = raw.readUInt32BE(at), sealed = (prefix & SEALED) !== 0, length = prefix & ~SEALED;
        if (at + 4 + length > raw.length) break;
        const bytes = raw.subarray(at + 4, at + 4 + length);
        if (sealed) {
          const opened = this.sealer?.open(docId, bytes);
          if (!opened) throw new Error('A sealed shared-vault document log cannot be opened on this computer right now');
          updates.push(opened);
        } else { updates.push(bytes); plain += 1; }
        at += 4 + length;
      }
      this.plain.set(docId, plain);
      if (at < raw.length) {
        // A record torn by a crash mid-append. Left in place, its length prefix would swallow the
        // next record appended after it, and every later edit to this note would be unreadable.
        const writer = await fs.open(this.#file(docId), constants.O_WRONLY | constants.O_NOFOLLOW);
        try { await writer.truncate(at); } finally { await writer.close(); }
      }
      this.records.set(docId, updates.length);
      this.sizes.set(docId, at);
      this.compacted.set(docId, updates.length <= 1 ? at : 0);
      return updates;
    } catch (error) {
      if (error.code === 'ENOENT') { this.sizes.set(docId, 0); return []; }
      throw error;
    } finally { await handle?.close(); }
  }

  /** Apply a document's stored history to `doc` (a fresh Y.Doc). */
  async hydrate(docId, doc) {
    const updates = await this.load(docId);
    if (updates.length) {
      Y.transact(doc, () => { for (const update of updates) Y.applyUpdate(doc, update); }, 'store');
      if (this.plain.get(docId) && this.#seals(docId)) await this.compact(docId, doc); // plain records from before the scope: rewritten sealed
    } else if (this.baseline) {
      const bytes = await this.baseline(docId);
      if (bytes) {
        Y.applyUpdate(doc, bytes, 'store');
        await this.compact(docId, doc);
        this.restore(docId, doc);
      }
    }
    return doc;
  }

  /** `origin.remote`: the update came from a member, so a lost document's history is arriving. */
  append(docId, update, doc, origin = null) {
    if (origin?.remote && doc) this.restore(docId, doc);
    // Counted now, not once written: updates applied in a burst must each see the ones before.
    this.sizes.set(docId, (this.sizes.get(docId) || 0) + 4 + update.length);
    return this.#queue(docId)(async () => {
      const file = this.#file(docId);
      const record = this.#frame(docId, Buffer.from(update.buffer, update.byteOffset, update.byteLength));
      await fs.appendFile(file, record, { mode: 0o600 });
      const count = (this.records.get(docId) || 0) + 1;
      this.records.set(docId, count);
      if (doc) this.noteState(docId, doc);
      // By count, and by size: a large note rewritten whole a few times must not pile up history.
      const grown = (this.sizes.get(docId) || 0) >= 2 * (this.compacted.get(docId) || 0) + COMPACT_AT;
      if (doc && (count >= COMPACT_RECORDS || grown)) await this.#compact(docId, doc);
    });
  }

  #seals(docId) { return docId !== 'index' && Boolean(this.sealer?.active()); }

  /** One length-prefixed log record: sealed when this vault seals note logs, else the plain update. */
  #frame(docId, bytes) {
    const sealed = this.#seals(docId) ? this.sealer.seal(docId, bytes) : null;
    const body = sealed || bytes;
    const record = Buffer.alloc(4 + body.length);
    record.writeUInt32BE((sealed ? body.length | SEALED : body.length) >>> 0, 0);
    body.copy ? body.copy(record, 4) : Buffer.from(body).copy(record, 4);
    return record;
  }

  /** Rewrite a log as one merged update. */
  compact(docId, doc) { return this.#queue(docId)(() => this.#compact(docId, doc)); }

  async #compact(docId, doc) {
    const file = this.#file(docId);
    const counted = this.sizes.get(docId) || 0;
    const update = Y.encodeStateAsUpdate(doc);
    const record = this.#frame(docId, Buffer.from(update));
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      // On the disk before it replaces the log: a crash leaves the old log or the new, never an empty one.
      const handle = await fs.open(temp, 'wx', 0o600);
      try { await handle.writeFile(record); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
    this.records.set(docId, 1); this.plain.set(docId, record.readUInt32BE(0) & SEALED ? 0 : 1);
    // Plus whatever arrived while this was being written (it will be appended after it).
    this.sizes.set(docId, record.length + Math.max(0, (this.sizes.get(docId) || 0) - counted));
    this.compacted.set(docId, record.length);
  }

  /** Whether a member's update of `bytes` may be added to a document (loaded first). */
  canGrow(docId, bytes) { return (this.sizes.get(docId) || 0) + bytes <= this.docLimit; }

  async remove(docId) {
    await this.#queue(docId)(() => fs.rm(this.#file(docId), { force: true }));
    this.sizes.delete(docId);
    this.compacted.delete(docId);
    delete this.manifest.docs[docId]; delete this.manifest.lost[docId];
    this.lost.delete(docId); this.expected.delete(docId); this.previousSynced.delete(docId);
    this.#saveSoon();
  }

  /** Remember complete document state, including deletions, for peer comparison. */
  noteState(docId, doc) {
    const digest = this.lost.has(docId) ? EMPTY : documentState(doc);
    if (this.lost.has(docId)) this.manifest.lost[docId] = { expected: this.expected.get(docId) || 'unknown', agreed: this.previousSynced.get(docId) || null };
    if (this.manifest.docs[docId] !== digest) {
      this.manifest.docs[docId] = digest;
      this.#saveSoon();
    }
  }

  /** Only a complete verified reconstruction may clear unresolved history loss. */
  restore(docId, doc, trustedSnapshot = false) {
    if (doc.store.pendingStructs || doc.store.pendingDs) return false;
    if (this.lost.has(docId) && (trustedSnapshot || this.expected.get(docId) === documentState(doc))) {
      if (this.expected.get(docId) === documentState(doc) && this.previousSynced.has(docId)) this.manifest.synced[docId] = this.previousSynced.get(docId);
      delete this.manifest.lost[docId];
      this.lost.delete(docId); this.expected.delete(docId); this.previousSynced.delete(docId); this.noteState(docId, doc);
      return true;
    }
    return false;
  }

  /**
   * The manifest, with `synced` and `folders` (the names of the member's files) behind getters: once the vault has the
   * Everyone scope they sit on disk sealed (logSeal.js), and open the first time anything reads them while this computer
   * holds the key. A locked computer never reads them, and writes the sealed record back as it found it.
   */
  #manifestOf(data) {
    const object = (v) => (v && typeof v === 'object' ? v : {});
    const own = { synced: object(data.synced), folders: object(data.folders) };
    const manifest = { docs: object(data.docs), lost: object(data.lost) };
    for (const name of ['synced', 'folders']) {
      Object.defineProperty(manifest, name, { enumerable: true,
        get: () => { this.unsealRest(); return own[name]; }, set: (value) => { this.unsealRest(); own[name] = value; } });
    }
    return manifest;
  }

  /** Opens the sealed names when the key is held; what this computer already knows wins over what the disk says. */
  unsealRest() {
    if (!this.rest || !this.sealer) return false;
    const value = this.sealer.openValue('manifest', this.rest);
    if (!value || typeof value !== 'object') return false;
    this.rest = null;
    const object = (v) => (v && typeof v === 'object' ? v : {});
    for (const name of ['synced', 'folders']) this.manifest[name] = { ...object(value[name]), ...this.manifest[name] };
    return true;
  }

  digest() { return { ...this.manifest.docs }; }

  /** The path and content hash last agreed between a file's document and the folder. */
  synced(fileId) { return this.manifest.synced[fileId] || null; }

  setSynced(fileId, value) {
    if (value) this.manifest.synced[fileId] = value;
    else delete this.manifest.synced[fileId];
    this.#saveSoon();
  }

  #saveSoon() {
    clearTimeout(this.manifestTimer);
    this.manifestTimer = setTimeout(() => { this.manifestTimer = null; this.flush().catch(() => {}); }, 300);
  }

  flush() {
    clearTimeout(this.manifestTimer);
    this.manifestTimer = null;
    this.unsealRest();
    const { docs, lost } = this.manifest, snapshot = JSON.parse(JSON.stringify({ docs, lost }));
    if (this.rest) snapshot.sealed = this.rest; // locked or key not yet held: the sealed names stay as they were
    else if (this.sealer?.active()) snapshot.sealed = this.sealer.sealValue('manifest', JSON.parse(JSON.stringify({ synced: this.manifest.synced, folders: this.manifest.folders })));
    else Object.assign(snapshot, JSON.parse(JSON.stringify({ synced: this.manifest.synced, folders: this.manifest.folders })));
    return this.manifestQueue(() => writePrivateJson(this.manifestFile, snapshot, MANIFEST_BYTES));
  }

  /** Wait for every pending append, then write the manifest. */
  async close() {
    await Promise.all([...this.serial.values()].map((queue) => queue(() => {})));
    await this.flush();
  }
}

module.exports = { DocStore, hashOf, DOC_ID, DOC_LIMIT, EMPTY };
