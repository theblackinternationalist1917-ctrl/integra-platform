'use strict';
/* Folder/document agreement: imports preserve outside edits; accepted metadata
 * places files through Vault's containment and conflict guards. Layout moves are
 * staged and journaled before any destination can replace an identity. */
const Y = require('yjs');
const { capture, assertCurrent } = require('../vaultBoundary');
const { kindOf, pathKey, portableFolder } = require('./paths');
const { scan, readText, readBytes, conflictCopy, sha, statOf } = require('./folder');
const { mergeInto, isLineFile } = require('./textMerge'), { historyMissing } = require('./bridgeHistory');
const { serialQueue } = require('./privateFile');
const { permissionToken, assertPermission, permissionCancelled, canWrite, canChangeIndex, whyNotIndex, recover } = require('./bridgePermissions');
const { relocate } = require('./layoutMoves');
const { placeFolders } = require('./bridgeFolders');
const { syncBlob, readBlob, writeBlob } = require('./bridgeBlobs');
const WRITE_MS = 300;
const LAYOUT_MS = 120;
const SWEEP_MS = 30 * 1000;
const { documentState: svOf } = require('./documentState');
class Bridge {
  /** `sweepMs`: how often the whole folder is checked anyway — macOS's file events can be dropped. */
  constructor({ docs, store, vault, trash, localDir = store.dir, permissions = null, recover: saveRejected = null, onBlobNeeded = () => {}, onBlobReady = () => {}, onSuperseded = () => {}, onError = () => {}, onNotShared = () => {}, sweepMs = SWEEP_MS }) {
    Object.assign(this, { docs, store, vault, trash, localDir, permissions, recover: saveRejected, onBlobNeeded, onBlobReady, onSuperseded, onError, onNotShared, sweepMs });
    this.sweepTimer = null;
    /** Files in the folder the vault does not carry, or could not take: path → why (reconcile). */
    this.materializationProblems = new Map(store.materializationProblems || []);
    this.notShared = new Map();
    this.onDisk = new Map(); // fileId -> path the file has in the folder
    this.base = new Map(); // fileId -> text last agreed with the folder (loaded notes only)
    this.writeTimers = new Map();
    this.layoutTimer = null;
    this.layoutCache = null;
    this.queue = serialQueue();
    this.stopped = false;
  }

  async start() {
    for (const [fileId, record] of Object.entries(this.store.manifest.synced)) {
      if (record?.path) this.onDisk.set(fileId, record.path);
    }
    this.vault.onExternalChange = (paths) => this.#run(() => this.#fromDisk(paths));
    this.docs.on('update', (docId, _update, origin) => this.#onDocUpdate(docId, origin));
    // An unloaded note matches its agreement record; its text need not stay in memory.
    this.docs.on('unload', (fileId) => this.base.delete(fileId));
    await this.#run(() => this.reconcile());
    // Cheap (one stat per file, reads only what changed), and it catches what the watcher missed.
    this.sweepTimer = setInterval(() => this.#run(() => this.reconcile()), this.sweepMs);
    this.sweepTimer.unref?.();
  }

  /** Write out whatever is pending, then stop listening. */
  async stop({ flush = true } = {}) {
    if (!flush) this.stopped = true;
    this.vault.onExternalChange = null;
    clearInterval(this.sweepTimer);
    const pending = [...this.writeTimers.keys()];
    for (const timer of this.writeTimers.values()) clearTimeout(timer);
    this.writeTimers.clear();
    clearTimeout(this.layoutTimer);
    if (flush) for (const fileId of pending) await this.#run(() => this.#writeText(fileId));
    this.stopped = true;
    await this.queue(() => {});
  }

  #run(fn) {
    return this.queue(async () => {
      if (this.stopped) return;
      try { await fn(); } catch (error) {
        if (!permissionCancelled(this, error)) {
          this.materializationProblems.set('layout', { path: '', reason: String(error.message || error) });
          this.onNotShared(); this.onError(error);
        }
      }
    });
  }

  layout() {
    if (!this.layoutCache) this.layoutCache = this.docs.layout();
    return this.layoutCache;
  }

  #onDocUpdate(docId, origin) {
    if (this.stopped) return;
    if (docId === 'index') {
      this.layoutCache = null;
      if (origin === 'disk') return;
      clearTimeout(this.layoutTimer);
      this.layoutTimer = setTimeout(() => this.#run(() => this.reconcile()), LAYOUT_MS);
      return;
    }
    if (origin === 'disk') return;
    clearTimeout(this.writeTimers.get(docId));
    this.writeTimers.set(docId, setTimeout(() => {
      this.writeTimers.delete(docId);
      this.#run(() => this.#writeText(docId));
    }, WRITE_MS));
  }


  /** Record metadata from the operation carrying this content: a later stat can be an outside edit's, taken as agreed for good. */
  async #agree(fileId, relPath, content) {
    const permission = permissionToken(this);
    const snapshot = typeof content === 'string' && this.vault.snapshots.get(relPath);
    const stat = typeof content === 'string' ? (snapshot?.content === content ? snapshot : null) : statOf.get(content) || null;
    assertPermission(this, permission);
    const doc = this.docs.loaded(fileId);
    const record = { path: relPath, hash: sha(content), mtime: stat?.mtimeMs ?? 0, size: stat?.size ?? 0 };
    if (doc) record.sv = svOf(doc);
    this.store.setSynced(fileId, record);
    this.onDisk.set(fileId, relPath);
    if (typeof content === 'string') this.base.set(fileId, content);
    if (this.docs.entry(fileId)?.kind === 'blob' && this.docs.entry(fileId).hash === record.hash) this.onBlobReady(fileId);
  }

  /** Neither side changed since the last agreement, judged without reading the file. */
  #untouched(fileId, file) {
    const record = this.store.synced(fileId);
    return Boolean(record && record.mtime === file.mtimeMs && record.size === file.size && this.store.manifest.docs[fileId] === record.sv);
  }

  /** Changes to the tree trigger reconciliation; known leaves sync individually. */
  async #fromDisk(paths = []) {
    const permission = permissionToken(this);
    const byPath = this.docs.byPath(this.layout());
    const files = [];
    for (const raw of paths) {
      const rel = raw;
      if (!kindOf(rel)) {
        const isDir = await this.vault.stat(rel).then((s) => s.isDirectory, () => false);
        if (isDir || [...this.onDisk.values()].some((p) => p.startsWith(`${rel}/`))) return this.reconcile();
        continue;
      }
      const fileId = byPath.get(pathKey(rel));
      const stat = fileId ? await this.vault.stat(rel).catch(() => null) : null;
      if (!stat || stat.isDirectory || this.onDisk.get(fileId) !== rel) return this.reconcile();
      files.push([fileId, rel, { mtimeMs: stat.mtimeMs, size: stat.size }]);
    }
    for (const [fileId, rel, file] of files) {
      assertPermission(this, permission);
      const entry = this.docs.entry(fileId);
      if (entry.kind === 'text') await this.#syncText(fileId, rel, file);
      else await this.#syncBlob(fileId, entry, rel, file);
    }
  }


  /** Reconcile each resource independently; failures stay visible and preserve its source. */
  reconcile() {
    return require('./bridgeReconcile').reconcile(this, {
      trash: rel => this.#trash(rel), forget: id => this.#forget(id), writeText: id => this.#writeText(id),
      syncText: (...args) => this.#syncText(...args), syncBlob: (...args) => this.#syncBlob(...args),
      hashOnDisk: rel => this.#hashOnDisk(rel), agree: (...args) => this.#agree(...args),
    });
  }

  async #hashOnDisk(relPath) {
    return kindOf(relPath) === 'text' ? sha((await readText(this.vault, relPath)) ?? '') : sha(await readBytes(this.vault, relPath));
  }

  #forget(fileId) {
    this.onDisk.delete(fileId);
    this.base.delete(fileId);
    this.store.setSynced(fileId, null);
  }


  async #syncText(fileId, relPath, file) {
    const permission = permissionToken(this);
    if (this.#untouched(fileId, file) || historyMissing(this, fileId, relPath)) return;
    const doc = await this.docs.text(fileId);
    const ytext = doc.getText('body');
    const record = this.store.synced(fileId);
    const disk = await readText(this.vault, relPath);
    assertPermission(this, permission);
    if (disk === null) return;
    const live = ytext.toString();
    const diskMoved = !record || sha(disk) !== record.hash;
    const docMoved = !record || svOf(doc) !== record.sv;
    if (!diskMoved && !docMoved) { await this.#agree(fileId, relPath, disk); return; }
    if (diskMoved) {
      if (!canWrite(this, fileId)) {
        if (disk !== live) await recover(this, relPath, disk, 'Outside edit to a read-only shared file', permission);
        await this.#writeText(fileId); return;
      }
      const base = this.base.get(fileId) ?? (record && !docMoved ? live : null);
      if (base === null && disk !== live) { await conflictCopy(this.vault, relPath, disk, { guard: () => assertPermission(this, permission) }); this.onSuperseded(relPath, disk, live, 'conflict'); }
      else if (base !== null) { mergeInto(ytext, base, disk, 'disk', { lines: isLineFile(relPath) }); if (docMoved) this.onSuperseded(relPath, disk, ytext.toString(), 'merged'); }
    }
    if (ytext.toString() === disk) await this.#agree(fileId, relPath, disk);
    else { this.base.set(fileId, disk); await this.#writeText(fileId); }
  }

  /** The note's document, out to its file — merging any outside edit found there first. */
  async #writeText(fileId) {
    const permission = permissionToken(this);
    const entry = this.docs.entry(fileId);
    if (this.heldDirectoryMoves?.length) {
      const held = new Map(); require('./directorySpelling').holdDirectoryFiles(this.heldDirectoryMoves, this.docs, this.onDisk, held);
      if (held.has(fileId)) return;
    }
    if (!entry || entry.deleted || entry.kind !== 'text') return;
    const relPath = this.onDisk.get(fileId) || this.layout().get(fileId);
    if (!relPath || historyMissing(this, fileId, relPath)) return;
    const doc = await this.docs.text(fileId);
    assertPermission(this, permission);
    const ytext = doc.getText('body');
    this.docs.pin(fileId);
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const disk = await readText(this.vault, relPath);
        assertPermission(this, permission);
        if (disk !== null) {
          const record = this.store.synced(fileId);
          const base = this.base.get(fileId) ?? (record && sha(disk) === record.hash ? disk : null);
          if (!canWrite(this, fileId)) {
            if (disk !== ytext.toString()) await recover(this, relPath, disk, 'Outside edit to a read-only shared file', permission);
          } else if (base === null) {
            if (disk !== ytext.toString()) { await conflictCopy(this.vault, relPath, disk, { guard: () => assertPermission(this, permission) }); this.onSuperseded(relPath, disk, ytext.toString(), 'conflict'); }
          } else if (disk !== base) {
            mergeInto(ytext, base, disk, 'disk', { lines: isLineFile(relPath) });
          }
        }
        const content = ytext.toString();
        if (disk === content) { await this.#agree(fileId, relPath, content); return; }
        let ok;
        assertPermission(this, permission);
        const guard = () => assertPermission(this, permission);
        if (disk === null) ok = await this.vault.create(relPath, content, { guard }).then(() => true, (e) => { if (/already exists/.test(e.message)) return false; throw e; });
        else ok = (await this.vault.write(relPath, content, { guard })).ok !== false;
        if (ok) { await this.#agree(fileId, relPath, content); return; }
      }
      throw new Error(`${relPath} keeps changing on disk; it will sync on the next change`);
    } finally { this.docs.unpin(fileId); }
  }


  async #syncBlob(fileId, entry, relPath, file) {
    await syncBlob(this, fileId, entry, relPath, file, (...args) => this.#agree(...args));
    const record = this.store.synced(fileId);
    if (record?.hash === this.docs.entry(fileId)?.hash && record.mtime === file.mtimeMs && record.size === file.size) this.onBlobReady(fileId);
  }

  /** A blob's bytes, if the copy here is the version the index names. */
  readBlob(fileId, missing) {
    return this.queue(async () => {
      const bytes = this.stopped ? null : await readBlob(this, fileId);
      if (!bytes) missing?.(); // Register waiting peers before releasing placement ownership.
      return bytes;
    });
  }

  /** Bytes from a member: written only if they are exactly the version the index names. */
  async prepareLayout(disk, problems = new Map()) {
    const token = permissionToken(this), owner = capture(this.vault);
    const guard = () => { assertCurrent(this.vault, owner); assertPermission(this, token); };
    require('./directorySpelling').holdDirectoryFiles(this.heldDirectoryMoves || [], this.docs, this.onDisk, problems);
    await relocate({ ...this, guard, rename: (...args) => this.#rename(...args) }, disk, problems);
    await placeFolders({ ...this, guard }, problems);
    return problems;
  }
  writeBlob(fileId, bytes) { return this.#run(() => writeBlob(this, fileId, bytes, (...args) => this.#agree(...args))); }


  async #rename(from, to, disk) {
    const permission = permissionToken(this);
    assertPermission(this, permission);
    await this.vault.rename(from, to, { guard: () => assertPermission(this, permission) });
    const file = disk?.get(from);
    if (disk && file) { disk.delete(from); disk.set(to, { ...file, path: to }); }
    this.#repath(from, to, false);
  }

  /** Files at `from` (or under it, for a folder) now live at `to`; ids and history kept. */
  #repath(from, to, tellIndex) {
    if (tellIndex) this.docs.index.transact(() => {
      for (const rel of this.docs.emptyFolders()) if (rel === from || rel.startsWith(`${from}/`)) {
        const raw = to + rel.slice(from.length), next = portableFolder(raw);
        this.docs.folders.delete(rel);
        if (this.permissions?.insideArea?.(next)) continue;
        this.docs.folders.set(next, require('./pathRecords').folderRecord(raw, null, next));
      }
    }, 'disk');
    for (const [fileId, have] of [...this.onDisk]) {
      const next = have === from ? to : have.startsWith(`${from}/`) ? to + have.slice(from.length) : null;
      if (!next) continue;
      if (tellIndex) this.docs.update(fileId, { path: next }, 'disk');
      this.onDisk.set(fileId, next);
      const record = this.store.synced(fileId);
      if (record) this.store.setSynced(fileId, { ...record, path: next });
    }
    this.layoutCache = null;
  }

  async #trash(relPath) {
    const permission = permissionToken(this);
    assertPermission(this, permission); await this.vault.trash(relPath, this.trash);
  }

  /** Bring one path in now (a note the window just made, about to be opened live). */
  ensure(relPath) { return this.#run(() => this.#fromDisk([relPath])); }

  /** The window renamed or moved something: the files keep their ids at the new paths. */
  moved(from, to) { return this.#run(async () => {
    if (!canChangeIndex(this, [from, to], { metadata: true, tree: true })) throw new Error('This shared file is read only');
    this.#repath(from, to, true);
  }); }

  /** An accepted assistant edit: merged into the live note like any outside change. */
  applyEdit(relPath, oldText, newText) {
    return this.queue(async () => {
      const permission = permissionToken(this);
      const fileId = this.docs.byPath(this.layout()).get(pathKey(relPath));
      if (!fileId || this.store.lost.has(fileId)) throw new Error('That note is not part of the shared vault yet');
      if (!canWrite(this, fileId)) throw new Error('This shared file is read only');
      const doc = await this.docs.text(fileId);
      assertPermission(this, permission);
      const merged = mergeInto(doc.getText('body'), oldText, newText, 'assistant');
      return { fileId, content: merged };
    });
  }
}

module.exports = { Bridge };
