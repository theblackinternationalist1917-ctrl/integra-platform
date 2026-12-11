'use strict';
/**
 * The mode-neutral file operations on `Vault` (plan 06 §5.3). Modules that used to join
 * `vault.resolve(rel)` into an `fs` call use these instead, so they work the same on a plain
 * folder and on a sealed vault. Every path is vault-relative and `/`-separated.
 *
 * Mixed into `Vault.prototype` by vault.js.
 */
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { cleanLogical } = require('./sealed/sealedBackend');
const { notFound } = require('./vaultSealed');

/** Largest file `readBytes` returns whole; bigger ones are read by range or stream. */
const WHOLE_FILE_BYTES = 256 * 1024 * 1024;
const SELF_WRITE_MS = 2000;
const crypto = require('node:crypto');

module.exports = {
  /** Attach a sealed backend as this vault's storage. The vault owns it and closes it with `close()`. */
  async openSealed(backend, root) {
    const closing = this.close(), generation = this.generation;
    await closing;
    if (generation !== this.generation) throw new Error('Vault changed while opening');
    this.sealed = backend;
    this.root = this.realRoot = path.resolve(root);
    this.rootIdentity = null;
    this.snapshots.clear();
    this.sealedListener = () => this.onExternalChange?.([]);
    backend.on('refresh', this.sealedListener);
    backend.watchOthers?.();
    return this.root;
  },

  /** The vault's name as people see it: its folder's name. */
  displayName() { return this.root ? path.basename(this.root) : ''; },

  async exists(rel) {
    if (this.sealed) { const p = cleanLogical(rel); return this.sealed.exists(p) || this.sealed.isFolder(p); }
    return fs.access(this.resolve(rel)).then(() => true, () => false);
  },

  async stat(rel) {
    if (this.sealed) {
      const p = cleanLogical(rel), file = this.sealed.stat(p);
      if (file) return { isDirectory: false, size: file.size, mtimeMs: file.mtime, version: file.sha256 };
      if (this.sealed.isFolder(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
      throw notFound(rel);
    }
    const s = await fs.stat(this.resolve(rel));
    return { isDirectory: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs, version: `${s.mtimeMs}:${s.size}` };
  },

  /** The path checked as a vault path (throws if it escapes or is not one); returns it in the form the other calls take. */
  checkPath(rel) {
    this.resolve(rel);
    return this.sealed ? cleanLogical(rel) : rel;
  },

  /** The file's real location in a plain folder, refused if a link takes it out of the vault or it is not one plain file. */
  async plainFile(rel) {
    const real = await fs.realpath(this.resolve(rel));
    const root = await fs.realpath(this.root);
    if (!real.startsWith(root + path.sep)) throw new Error('Path escapes the vault');
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.nlink > 1) throw new Error('Not a plain file');
    return { real, stat };
  },

  /** `{ mtimeMs, size, mode }` of one plain file (not a link out of the vault, a folder or a hard-linked file). */
  async fileStat(rel) {
    if (!this.sealed) return (await this.plainFile(rel)).stat;
    const s = await this.stat(rel);
    if (s.isDirectory) throw new Error('Not a plain file');
    return { mtimeMs: s.mtimeMs, size: s.size, mode: 0o600 };
  },

  /** What the kept-originals of this vault are filed under: stable per vault, never a path. */
  scopeId() {
    return crypto.createHash('sha256').update(this.scopeKey()).digest('hex');
  },

  /** Stable text naming this vault for per-vault page and speech state: its folder, or a sealed vault's id. */
  scopeKey() {
    return this.sealed ? this.sealed.vaultId : this.root;
  },

  /** The folder to compare outside picks against, or null when the vault has no readable folder (sealed). */
  plainRoot() {
    return this.sealed ? null : this.realRoot || this.root;
  },

  /**
   * Replace an existing file whole. A plain folder gets a hidden temporary file renamed into place, so the file is
   * never half-written; `check` runs once the bytes are ready and just before they land.
   */
  async replaceBytes(rel, buffer, { check = () => {} } = {}) {
    if (this.sealed) {
      check();
      await this.sealed.write(cleanLogical(rel), buffer, { mtime: Date.now() });
      return this.fileStat(rel);
    }
    const { real, stat } = await this.plainFile(rel);
    const temp = path.join(path.dirname(real), `.${path.basename(real)}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(temp, buffer, { flag: 'wx', mode: stat.mode & 0o777 });
      check();
      this.selfWrites.set(this.resolve(rel), Date.now() + SELF_WRITE_MS);
      await fs.rename(temp, real);
    } finally { await fs.rm(temp, { force: true }); }
    return this.fileStat(rel);
  },

  /** A new file that must not exist yet (`wx`). */
  async createBytes(rel, buffer) {
    if (this.sealed) {
      if (await this.exists(rel)) throw new Error(`already exists: ${rel}`);
      return void await this.sealed.write(cleanLogical(rel), buffer, { mtime: Date.now() });
    }
    this.selfWrites.set(this.resolve(rel), Date.now() + SELF_WRITE_MS);
    await fs.writeFile(this.resolve(rel), buffer, { flag: 'wx', mode: 0o600 });
  },

  /** A vault file copied out to a new file on disk: a clone in a plain vault, the opened bytes in a sealed one. */
  async copyOut(rel, destination) {
    if (this.sealed) return void await fs.writeFile(destination, await this.sealed.read(cleanLogical(rel)), { flag: 'wx', mode: 0o600 });
    const flags = require('node:fs').constants;
    await fs.copyFile(this.resolve(rel), destination, flags.COPYFILE_EXCL | flags.COPYFILE_FICLONE);
  },

  /** A new file copied from a file on disk: an APFS clone in a plain vault, so a large one costs neither memory nor space. */
  async createFrom(rel, source) {
    if (this.sealed) {
      if (await this.exists(rel)) throw new Error(`already exists: ${rel}`);
      return void await this.sealed.write(cleanLogical(rel), await fs.readFile(source), { mtime: Date.now() });
    }
    const flags = require('node:fs').constants;
    this.selfWrites.set(this.resolve(rel), Date.now() + SELF_WRITE_MS);
    await fs.copyFile(source, this.resolve(rel), flags.COPYFILE_EXCL | flags.COPYFILE_FICLONE);
  },

  /** The immediate children of a folder, hidden ones included: `[{ name, isDirectory }]`, empty if it is not there. */
  async listDir(rel) {
    if (this.sealed) {
      const p = cleanLogical(rel), under = p ? `${p}/` : '', seen = new Map();
      for (const e of this.sealed.list(p)) {
        const [first, ...more] = e.path.slice(under.length).split('/');
        seen.set(first, more.length > 0 || seen.get(first) === true);
      }
      for (const f of this.sealed.folders()) if (f.startsWith(under) && f !== p) seen.set(f.slice(under.length).split('/')[0], true);
      return [...seen].map(([name, isDirectory]) => ({ name, isDirectory }));
    }
    const entries = await fs.readdir(this.resolve(rel), { withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
    return entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() }));
  },

  async mkdirp(rel) {
    if (this.sealed) return this.sealed.mkdir(cleanLogical(rel));
    await fs.mkdir(this.resolve(rel), { recursive: true });
  },

  /** `unlimited` is for the document readers, which open a file whatever its size. */
  async readBytes(rel, { unlimited = false } = {}) {
    if (this.sealed) return this.sealed.read(cleanLogical(rel));
    const abs = this.resolve(rel);
    if (!unlimited && (await fs.stat(abs)).size > WHOLE_FILE_BYTES) throw new Error('File is too large to read whole');
    return fs.readFile(abs);
  },

  /** Bytes `[start, end)` of a file: decrypts only the chunks touched on a sealed vault. */
  async readRange(rel, start, end) {
    if (this.sealed) return this.sealed.readRange(cleanLogical(rel), start, end);
    const handle = await fs.open(this.resolve(rel), 'r');
    try {
      const { size } = await handle.stat();
      const to = Math.min(end, size), from = Math.max(0, start);
      if (to <= from) return Buffer.alloc(0);
      const out = Buffer.alloc(to - from);
      let got = 0;
      while (got < out.length) {
        const { bytesRead } = await handle.read(out, got, out.length - got, from + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return out.subarray(0, got);
    } finally { await handle.close(); }
  },

  /** The file as an async iterable of Buffers. */
  readStream(rel, start = 0, end = Infinity) {
    if (this.sealed) return this.sealed.readStream(cleanLogical(rel), start, end);
    const options = { start, ...(Number.isFinite(end) ? { end: end - 1 } : {}) };
    return fsSync.createReadStream(this.resolve(rel), options);
  },

  /** Write `source` (Buffer, string or async iterable) as a whole file, replacing it. The caller guards permission. */
  async writeBytes(rel, source) {
    if (this.sealed) return this.sealed.write(cleanLogical(rel), source, { mtime: Date.now() });
    const abs = this.resolve(rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    if (typeof source === 'string' || Buffer.isBuffer(source)) return fs.writeFile(abs, source, { mode: 0o600 });
    const out = fsSync.createWriteStream(abs, { mode: 0o600 });
    for await (const piece of source) if (!out.write(piece)) await new Promise((r) => out.once('drain', r));
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  },

  /** Copy a file or folder inside the vault. Never replaces: a taken target is an error. */
  async copy(from, to) {
    if (!this.sealed) return fs.cp(this.resolve(from), this.resolve(to), { recursive: true, errorOnExist: true, force: false });
    const a = cleanLogical(from), b = cleanLogical(to);
    if (await this.exists(b)) throw new Error(`already exists: ${to}`);
    if (this.sealed.exists(a)) return void await this.sealed.write(b, this.sealed.readStream(a), { mtime: Date.now() });
    if (!this.sealed.isFolder(a)) throw notFound(from);
    for (const f of this.sealed.folders().filter((d) => d === a || d.startsWith(`${a}/`))) await this.sealed.mkdir(`${b}${f.slice(a.length)}`);
    for (const f of this.sealed.list(a)) await this.sealed.write(`${b}${f.path.slice(a.length)}`, this.sealed.readStream(f.path), { mtime: f.mtime });
  },

  /**
   * Copy a file or folder from outside the vault (a Finder drop) into it. The source is only read.
   * Links, sockets and devices are skipped and reported, never followed.
   */
  async importFrom(abs, rel) {
    const skipped = [];
    if (!this.sealed) {
      await fs.cp(abs, this.resolve(rel), { recursive: true, errorOnExist: true, force: false });
      return { skipped };
    }
    const walk = async (src, dest) => {
      const info = await fs.lstat(src);
      if (info.isDirectory()) {
        await this.sealed.mkdir(cleanLogical(dest));
        for (const name of (await fs.readdir(src)).sort()) await walk(path.join(src, name), `${dest}/${name}`);
      } else if (info.isFile()) {
        await this.sealed.write(cleanLogical(dest), fsSync.createReadStream(src), { mtime: info.mtimeMs });
      } else skipped.push({ path: src, why: info.isSymbolicLink() ? 'link' : 'not a file' });
    };
    if (await this.exists(rel)) throw new Error(`already exists: ${rel}`);
    await walk(abs, rel);
    return { skipped };
  },

  /**
   * Delete the way this vault does it: a sealed vault keeps the path restorable ("recently deleted");
   * a plain folder hands the file to `trashAbs` (the OS Trash), never an unlink.
   */
  async trash(rel, trashAbs) {
    if (this.sealed) return this.sealed.remove(cleanLogical(rel));
    return trashAbs(await this.pathFor(rel));
  },
};
