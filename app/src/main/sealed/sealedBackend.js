'use strict';
/*
 * The sealed vault backend: logical vault-relative paths in, sealed objects and journal records
 * on disk (docs/ENCRYPTED_VAULT_FORMAT.md). Everything above it keeps using paths such as
 * `Notes/Plan.md`; the file names on disk are random.
 *
 * Writes are ordered so a crash loses nothing: the object is complete and flushed before its
 * journal record exists. An object with no record (the crash fell between the two) is found
 * by `recover()` and put under "Recovered files". Nothing here ever removes a user's file:
 * a delete moves the path to "recently deleted", and old versions stay as objects.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { sealError, zero } = require('./crypto');
const { clock } = require('./hlc');
const header = require('./header');
const { Journal } = require('./journal');
const { Manifest } = require('./manifest');
const objects = require('./object');
const lock = require('./lock');

const RECOVERED = 'Recovered files';

/** A logical path: NFC, forward slashes, no empty, `.` or `..` segment, no control characters. */
function cleanLogical(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 900) throw sealError('path', 'Bad path');
  const normal = value.normalize('NFC');
  if (/[\u0000-\u001f\u007f\\]/.test(normal) || !normal.isWellFormed() || normal.startsWith('/')) throw sealError('path', 'Bad path');
  const parts = normal.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw sealError('path', 'Bad path');
  return parts.join('/');
}

class SealedBackend extends EventEmitter {
  constructor(dir, { vbk, deviceId, vaultId, header: head, releaseLock, now }) {
    super();
    this.dir = dir; this.vbk = vbk; this.deviceId = deviceId; this.vaultId = vaultId; this.header = head;
    this.clock = clock(deviceId, now);
    this.journal = new Journal(dir, { vbk, device: deviceId });
    this.manifest = new Manifest();
    this.keys = [{ id: 'base', key: vbk }];
    this.problems = [];
    this.releaseLock = releaseLock;
    this.queue = Promise.resolve();
    this.closed = false;
  }

  /** A new vault in `dir` (made if needed; refused if a vault is already there). */
  static async create(dir, { deviceId, unlockKey, recoveryKey, now: clockNow }) {
    await fs.mkdir(dir, { recursive: true });
    try { await header.readHeader(dir); throw sealError('exists', 'A vault is already here'); } catch (e) { if (e.code !== 'missing') throw e; }
    const releaseLock = await lock.acquire(dir);
    const { header: head, vbk } = await header.createHeader(dir, { deviceId, unlockKey, recoveryKey, now: new Date(clockNow ? clockNow() : Date.now()) });
    const backend = new SealedBackend(dir, { vbk, deviceId, vaultId: head.vaultId, header: head, releaseLock, now: clockNow });
    await backend.refresh();
    return backend;
  }

  /**
   * Open a vault with this device's `unlockKey`, or with the `recoveryKey` (which also adds this device
   * to the header, given an `unlockKey` to wrap with).
   */
  static async open(dir, { deviceId, unlockKey, recoveryKey, now }) {
    let head = await header.readHeader(dir);
    const vbk = header.unwrap(head, { deviceId, unlockKey, recoveryKey });
    const releaseLock = await lock.acquire(dir);
    try {
      const haveWrap = head.wraps.some((w) => w.kind === 'device' && w.device === deviceId);
      if (!haveWrap && unlockKey) head = await header.addDevice(dir, head, { deviceId, unlockKey, vbk });
      const backend = new SealedBackend(dir, { vbk, deviceId, vaultId: head.vaultId, header: head, releaseLock, now });
      await backend.refresh();
      return backend;
    } catch (error) { await releaseLock(); zero(vbk); throw error; }
  }

  /** Run `task` after every earlier mutation, so base objects and sequence numbers never race. */
  serial(task) {
    const run = this.queue.then(() => { if (this.closed) throw sealError('closed', 'The vault is closed'); return task(); });
    this.queue = run.catch(() => {});
    return run;
  }

  /** Re-read every device's journal (after a cloud folder delivered more). */
  async refresh() {
    const { records, problems } = await this.journal.readAll();
    for (const r of records) this.clock.observe(r.hlc);
    this.manifest = Manifest.fold(records);
    this.problems = problems;
    this.emit('refresh');
    return { problems };
  }

  async record(fields) {
    const full = await this.journal.append({ ...fields, hlc: this.clock.tick() });
    this.manifest.apply(full);
    if (this.journal.needsSnapshot()) await this.journal.snapshot().catch(() => {});
    return full;
  }

  entry(p) { return this.manifest.files.get(cleanLogical(p)) || null; }
  exists(p) { return this.manifest.files.has(cleanLogical(p)); }
  stat(p) { const e = this.entry(p); return e && { path: e.path, size: e.size, mtime: e.mtime, sha256: e.sha256, kind: e.kind }; }
  isFolder(p) {
    const prefix = `${cleanLogical(p)}/`;
    return this.manifest.folders.has(prefix.slice(0, -1)) || [...this.manifest.files.keys()].some((k) => k.startsWith(prefix));
  }

  /** Every file whose path starts with `prefix` (a folder name, or empty for all), sorted by path. */
  list(prefix = '') {
    const under = prefix ? `${cleanLogical(prefix)}/` : '';
    return [...this.manifest.files.values()].filter((e) => e.path.startsWith(under)).map((e) => ({ path: e.path, size: e.size, mtime: e.mtime, kind: e.kind })).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  folders() { return [...this.manifest.folders].sort(); }
  listTrash() { return this.manifest.trash.map((t) => ({ path: t.path, size: t.entry.size, objectId: t.entry.objectId })); }

  addKey(id, key) { if (!this.keys.some((k) => k.id === id)) this.keys.push({ id, key }); }
  /** Forgets every key but the base key and those `keep(id)` allows. The files stay, unreadable until the key is back. */
  dropKeys(keep) { this.keys = this.keys.filter((k) => k.id === 'base' || keep(k.id)); }
  async object(e) { return objects.openObject(objects.objectPath(this.dir, e.objectId), this.keys); }

  async read(p) {
    const e = this.entry(p);
    if (!e) throw sealError('ENOENT', `No such file: ${p}`);
    return objects.readAll(await this.object(e));
  }

  async readRange(p, start, end) {
    const e = this.entry(p);
    if (!e) throw sealError('ENOENT', `No such file: ${p}`);
    return objects.readRange(await this.object(e), start, end);
  }

  async *readStream(p, start, end) {
    const e = this.entry(p);
    if (!e) throw sealError('ENOENT', `No such file: ${p}`);
    yield* objects.readStream(await this.object(e), start, end);
  }

  /** Seal `source` (Buffer, string, or async iterable of Buffers) as the new content of `p`. */
  write(p, source, { mtime = Date.now(), kind = 'file', keyring } = {}) {
    const logical = cleanLogical(p);
    // A shared vault's folder areas (collab/areaAtRest.js) name the key a path is sealed under; elsewhere it is the base key.
    if (!keyring) { const want = this.keyringFor?.(logical); keyring = want && this.keys.some((k) => k.id === want) ? want : 'base'; }
    return this.serial(async () => {
      const key = this.keys.find((k) => k.id === keyring);
      if (!key) throw sealError('no-key', 'No such key');
      const base = this.manifest.files.get(logical)?.objectId || null;
      const info = await objects.writeObject(this.dir, { key: key.key, keyring, path: logical, kind, mtime, source });
      await this.record({ op: 'put', path: logical, objectId: info.objectId, size: info.size, mtime, sha256: info.sha256, kind, keyring, base });
      this.emit('change', { type: 'put', path: logical });
      return this.stat(logical);
    });
  }

  /** Move a file, or a folder with everything in it. Never replaces: a taken name keeps both. */
  move(from, to) {
    const a = cleanLogical(from); const b = cleanLogical(to);
    return this.serial(async () => {
      const files = this.manifest.files;
      if (files.has(a)) {
        await this.record({ op: 'move', from: a, path: b, base: files.get(a).objectId });
      } else {
        const prefix = `${a}/`;
        const inside = [...files.keys()].filter((k) => k.startsWith(prefix));
        const marked = [...this.manifest.folders].filter((f) => f === a || f.startsWith(prefix));
        if (!inside.length && !marked.length) throw sealError('ENOENT', `No such file: ${from}`);
        for (const k of inside) await this.record({ op: 'move', from: k, path: `${b}/${k.slice(prefix.length)}`, base: files.get(k).objectId });
        for (const f of marked) { await this.record({ op: 'rmdir', path: f }); await this.record({ op: 'mkdir', path: f === a ? b : `${b}/${f.slice(prefix.length)}` }); }
      }
      this.emit('change', { type: 'move', path: b, from: a });
    });
  }

  mkdir(p) { const logical = cleanLogical(p); return this.serial(async () => { await this.record({ op: 'mkdir', path: logical }); this.emit('change', { type: 'mkdir', path: logical }); }); }

  /** Delete moves to "recently deleted" (restorable); a folder's files each go there. */
  remove(p) {
    const a = cleanLogical(p);
    return this.serial(async () => {
      const files = this.manifest.files;
      const doomed = files.has(a) ? [a] : [...files.keys()].filter((k) => k.startsWith(`${a}/`));
      for (const k of doomed) await this.record({ op: 'delete', path: k, base: files.get(k).objectId });
      for (const f of [...this.manifest.folders].filter((f) => f === a || f.startsWith(`${a}/`))) await this.record({ op: 'rmdir', path: f });
      this.emit('change', { type: 'delete', path: a });
    });
  }

  restore(p, objectId) { const a = cleanLogical(p); return this.serial(async () => { await this.record({ op: 'restore', path: a, objectId }); this.emit('change', { type: 'restore', path: a }); }); }

  /** Forget a recently deleted file for good (the sealed object itself stays on disk). */
  purge(p, objectId) { const a = cleanLogical(p); return this.serial(() => this.record({ op: 'purge', path: a, objectId })); }

  /**
   * Find objects no journal record names (a crash between object and record, or lost journals)
   * and give each a place under "Recovered files". When there is no record at all, the newest
   * version of each path is put back at its own path instead ("rebuild index").
   */
  recover() {
    return this.serial(async () => {
      const found = [];
      let shards = [];
      try { shards = await fs.readdir(path.join(this.dir, 'objects')); } catch { return { recovered: [], unreadable: [] }; }
      const unreadable = [];
      for (const shard of shards) {
        let names = [];
        try { names = await fs.readdir(path.join(this.dir, 'objects', shard)); } catch { continue; }
        for (const name of names.filter((n) => n.endsWith('.iob'))) {
          const id = name.slice(0, -4);
          if (this.manifest.referenced.has(id)) continue;
          try { found.push((await objects.openObject(path.join(this.dir, 'objects', shard, name), this.keys)).header); } catch (error) { unreadable.push({ id, why: error.code }); }
        }
      }
      const rebuild = this.manifest.referenced.size === 0;
      found.sort((x, y) => x.mtime - y.mtime || (x.objectId < y.objectId ? -1 : 1));
      const newest = new Map();
      if (rebuild) for (const h of found) newest.set(h.path, h.objectId);
      const taken = (p) => this.manifest.files.has(p);
      const recovered = [];
      for (const h of found) {
        let target = rebuild && newest.get(h.path) === h.objectId && !taken(h.path) ? h.path : `${RECOVERED}/${h.path}`;
        for (let n = 2; taken(target); n += 1) target = `${RECOVERED}/${h.path} (${n})`;
        await this.record({ op: 'put', path: target, objectId: h.objectId, size: h.size, mtime: h.mtime, sha256: h.sha256, kind: h.kind, keyring: h.keyring, base: null });
        recovered.push({ path: target, objectId: h.objectId });
      }
      if (recovered.length) this.emit('change', { type: 'recover' });
      return { recovered, unreadable };
    });
  }

  /** Follow other devices' journals (a vault in a cloud folder); stopped by close(). */
  watchOthers(options) {
    this.unwatch?.();
    this.unwatch = require('./journalWatch').watchJournal(this, options);
  }

  async close() {
    if (this.closed) return;
    this.unwatch?.(); this.unwatch = null;
    await this.queue;
    this.closed = true;
    zero(this.vbk);
    await this.releaseLock();
  }
}

module.exports = { SealedBackend, cleanLogical, RECOVERED };
