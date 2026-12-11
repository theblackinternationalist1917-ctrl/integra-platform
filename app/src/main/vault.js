'use strict';
/**
 * The vault: one folder of markdown on disk, and the only code that touches it.
 *
 * Exactly one vault is in scope at a time. Switching replaces it; nothing ever puts two in
 * play, which is what keeps [[links]] unambiguous, search bounded, and the assistant's
 * retrieval corpus a defined set.
 *
 * Writes are autosaved and guarded rather than prompted. Before writing, the file is
 * re-read and compared on mtime *and* content: if it moved underneath us the write is
 * refused and a conflict is returned, never a silent clobber. A write also opens a short
 * suppression window so the watcher does not report our own edit as an external change.
 */

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { openNoFollow } = require('./noFollow');
const { capture, assertCurrent } = require('./vaultBoundary');
const { readHandle, readNoteFile, NOTE_BYTES } = require('./noteRead');

const sealedOps = require('./vaultSealed');
/** TEXT_EXT: files we will open (the rest are listed, not editable). SKIP_DIRS: hidden *and* frequently enormous. */
const { TEXT_EXT, SKIP_DIRS } = sealedOps;
/** How long after our own write the watcher ignores events for that path. */
const SELF_WRITE_MS = 900;

class Vault {
  /**
   * `hideOwnWrites: false` reports every change, own writes included: a shared vault's
   * bridge must not miss an outside edit that lands just after one of its own writes.
   */
  constructor({ hideOwnWrites = true } = {}) {
    this.hideOwnWrites = hideOwnWrites;
    this.root = null;
    this.realRoot = null;
    this.generation = 0;
    this.rootIdentity = null;
    this.snapshots = new Map(); // relPath -> { content, mtimeMs, size }
    this.selfWrites = new Map(); // absPath -> expiry timestamp
    this.watchPaths = new Set(); // vault-relative paths changed since the last report
    this.watcher = null;
    this.watchTimer = null;
    this.onExternalChange = null;
    this.writePermission = null; this.readPermission = null;
    this.sealed = null; // a SealedBackend when the vault is encrypted (vaultIo.openSealed); null for a plain folder
    this.sealedListener = null;
    this.sealedOpener = null; // the key service (sealed/keyService.js): opens a folder that holds a sealed vault
  }

  get isOpen() {
    return this.root !== null;
  }

  assertReadable() {
    const state = this.readPermission?.();
    if (state?.blocked) throw new Error(state.reason || 'This vault needs to reconnect');
  }

  /** Absolute path for a vault-relative one, including paths through existing symlinks. */
  resolve(relPath) {
    if (!this.root) throw new Error('no vault is open');
    this.assertReadable();
    if (typeof relPath !== 'string' || relPath.includes('\0')) throw new Error('Invalid vault path');
    if (this.sealed) return sealedOps.resolve(this, relPath);
    const stat = fsSync.statSync(this.root);
    if (this.rootIdentity && (stat.dev !== this.rootIdentity.dev || stat.ino !== this.rootIdentity.ino))
      throw new Error('Vault folder was replaced; reopen it');
    const abs = path.resolve(this.root, relPath);
    const inside = abs === this.root || abs.startsWith(this.root + path.sep);
    if (!inside) {
      // The renderer is untrusted by construction, so this is a boundary and not a sanity
      // check: `../../.ssh/id_rsa` must not resolve just because a path string asked.
      throw new Error(`path escapes the vault: ${relPath}`);
    }
    // Check the nearest existing path. This covers an existing file or symlink, an
    // existing symlinked parent of a new file, and a new tree of directories.
    // A dangling symlink is refused: walking up to its parent would otherwise
    // make a future write follow that link outside the vault.
    let existing = abs;
    while (true) {
      try {
        const real = fsSync.realpathSync.native(existing);
        if (real !== this.realRoot && !real.startsWith(this.realRoot + path.sep))
          throw new Error(`path escapes the vault through a symlink: ${relPath}`);
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        try {
          if (fsSync.lstatSync(existing).isSymbolicLink())
            throw new Error(`path escapes the vault through a dangling symlink: ${relPath}`);
        } catch (statError) {
          if (statError.code !== 'ENOENT') throw statError;
        }
        const parent = path.dirname(existing);
        if (parent === existing) throw error;
        existing = parent;
      }
    }
    return abs;
  }

  /** Same checked path for callers that await a vault path. */
  safe(relPath) { return this.resolve(relPath); }

  /** Main-process policy hook. A token also prevents an in-flight write crossing a policy change. */
  assertWritable(relPath, options = {}) {
    this.resolve(relPath);
    const permission = this.writePermission
      ? this.writePermission(relPath, options) : { allowed: true, policyHash: null };
    if (!permission || permission.allowed !== true)
      throw new Error(permission?.reason || 'This shared file is read only');
    if (Object.hasOwn(options, 'policyHash') && permission.policyHash !== options.policyHash)
      throw new Error('Shared-vault permissions changed; try again');
    return permission;
  }

  async open(root) {
    const closing = this.close(), openedGeneration = this.generation;
    await closing;
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) throw new Error(`not a folder: ${root}`);
    if (await this.sealedOpener?.isSealed(root)) return this.openSealed(await this.sealedOpener.openVault(path.resolve(root)), root);
    const resolved = path.resolve(root);
    const real = await fs.realpath(resolved);
    const identity = await fs.stat(resolved);
    if (openedGeneration !== this.generation) throw new Error('Vault changed while opening');
    this.root = resolved;
    this.realRoot = real;
    this.rootIdentity = identity;
    this.snapshots.clear();
    this.#watch();
    return this.root;
  }

  async close() {
    this.generation++;
    this.rootIdentity = null;
    clearTimeout(this.watchTimer);
    this.watchTimer = null;
    this.watchPaths.clear();
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    this.root = null;
    this.realRoot = null;
    this.snapshots.clear();
    this.selfWrites.clear();
    const sealed = this.sealed;
    this.sealed = null;
    if (sealed) { sealed.off('refresh', this.sealedListener); await sealed.close(); }
  }

  /** The whole tree, as nested nodes. Directories first, then files, each alphabetical. */
  async tree(relDir = '') {
    const abs = this.resolve(relDir);
    if (this.sealed) return sealedOps.tree(this, relDir);
    let entries;
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return [];
    }
    // Entries of one folder are read in parallel: the walk is bound by stat round trips, not by CPU.
    // A plain file or folder inside a folder already checked cannot leave the vault; only a symlink
    // needs the full resolve (it may point outside, or dangle).
    const settled = await Promise.all(entries.map(async (entry) => {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) return null;
      // Vault-relative paths are `/`-separated on every platform (the renderer splits on `/`).
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      // A linked note outside this vault must not enter the explorer or index.
      if (entry.isSymbolicLink()) { try { this.resolve(rel); } catch { return null; } }
      const stat = await fs.stat(path.join(this.root, rel)).catch(() => null); // vanished between listing and stat: listed without a time
      const { mtimeMs = 0, size = 0, birthtimeMs = 0 } = stat || {};
      if (entry.isDirectory()) {
        // A folder's date is its own (the last time something was added or removed in it),
        // for the file explorer's Modified column.
        return { kind: 'dir', name: entry.name, path: rel, mtimeMs, birthtimeMs, children: await this.tree(rel) };
      }
      const ext = path.extname(entry.name).toLowerCase();
      return { kind: 'file', name: entry.name, path: rel, mtimeMs, size, birthtimeMs, ext, editable: TEXT_EXT.has(ext) };
    }));
    const out = settled.filter(Boolean);
    out.sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1,
    );
    this.assertReadable();
    return out;
  }

  async read(relPath) {
    if (this.sealed) { this.resolve(relPath); return sealedOps.readNote(this, relPath); }
    const owner = capture(this);
    const abs = fsSync.realpathSync.native(this.resolve(relPath));
    const record = await readNoteFile(abs);
    assertCurrent(this, owner);
    this.resolve(relPath);
    this.snapshots.set(relPath, record);
    return { path: relPath, content: record.content, mtimeMs: record.mtimeMs };
  }

  notePath(relPath) {
    const abs = this.resolve(relPath);
    if (abs === this.root || !TEXT_EXT.has(path.extname(abs).toLowerCase()))
      throw new Error('Only text notes can be written');
    return abs;
  }

  /**
   * Write, unless the file moved underneath us.
   *
   * Returns `{ ok: true, mtimeMs }`, or `{ ok: false, conflict: {...} }` carrying the disk
   * content so the caller can offer take-disk / keep-mine / save-a-copy. It never throws
   * for a conflict: a conflict is an outcome, not an error.
   */
  async write(relPath, content, { guard = () => {} } = {}) {
    if (typeof content !== 'string') throw new Error('Note content must be text');
    if (Buffer.byteLength(content) > NOTE_BYTES) throw new Error('Note is too large to save safely');
    if (this.sealed) return sealedOps.writeNote(this, relPath, content, guard);
    const owner = capture(this);
    const abs = this.notePath(relPath);
    const permission = this.assertWritable(relPath);
    const writable = () => { guard(); return this.assertWritable(relPath, { policyHash: permission.policyHash }); };
    writable();
    const snapshot = this.snapshots.get(relPath);
    let wasMissing = false;

    if (snapshot) {
      let current = null;
      try {
        current = await readNoteFile(fsSync.realpathSync.native(this.resolve(relPath)));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        wasMissing = true;
        current = null; // deleted underneath us; writing recreates it, which is the kind thing
      }
      if (current && current.content !== snapshot.content) {
        return {
          ok: false,
          conflict: {
            path: relPath,
            diskContent: current.content,
            mineContent: content,
            detectedAt: Date.now(),
          },
        };
      }
    }

    assertCurrent(this, owner);
    writable();
    this.selfWrites.set(abs, Date.now() + SELF_WRITE_MS);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    assertCurrent(this, owner);
    this.notePath(relPath);
    // Resolve an intentionally supported internal link, then refuse leaf replacement.
    // A new note has no real path yet; its folder does. Comparing the unresolved path with the
    // real root refused every new note in a vault reached through a symlink (/var → /private/var).
    const target = await fs.realpath(abs).catch(async (e) => {
      if (e.code === 'ENOENT') return path.join(await fs.realpath(path.dirname(abs)), path.basename(abs));
      throw e;
    });
    assertCurrent(this, owner); this.notePath(relPath); writable();
    if (target !== this.realRoot && !target.startsWith(this.realRoot + path.sep)) throw new Error('Path escapes the vault');
    const handle = await openNoFollow(target, fsSync.constants.O_RDWR | fsSync.constants.O_CREAT | fsSync.constants.O_NONBLOCK, 0o600);
    let stat;
    try {
      stat = await handle.stat();
      if (!stat.isFile() || stat.nlink > 1) throw new Error('Refusing to overwrite a non-file or hard-linked note');
      if (snapshot && !(wasMissing && stat.size === 0)) {
        const disk = await readHandle(handle);
        if (disk.content !== snapshot.content) return { ok: false, conflict: {
          path: relPath, diskContent: disk.content, mineContent: content, detectedAt: Date.now(),
        } };
      }
      assertCurrent(this, owner); this.notePath(relPath); writable();
      await handle.truncate(0); writable(); await handle.writeFile(content, 'utf8');
      stat = await handle.stat();
    } finally { await handle.close(); }
    assertCurrent(this, owner);
    this.snapshots.set(relPath, { content, mtimeMs: stat.mtimeMs, size: stat.size });
    return { ok: true, mtimeMs: stat.mtimeMs };
  }

  /** Force a write that lost a conflict, after the user chose to keep theirs. */
  async writeForce(relPath, content) {
    this.assertWritable(relPath);
    this.snapshots.delete(relPath);
    return this.write(relPath, content);
  }

  async create(relPath, content = '', { guard = () => {} } = {}) {
    if (typeof content !== 'string') throw new Error('Note content must be text');
    if (Buffer.byteLength(content) > NOTE_BYTES) throw new Error('Note is too large to save safely');
    if (this.sealed) return sealedOps.createNote(this, relPath, content, guard);
    const owner = capture(this);
    const abs = this.notePath(relPath);
    const permission = this.assertWritable(relPath, { create: true });
    const writable = () => this.assertWritable(relPath, { create: true, policyHash: permission.policyHash });
    guard();
    writable();
    await fs.mkdir(path.dirname(abs), { recursive: true });
    assertCurrent(this, owner); guard(); this.notePath(relPath); writable();
    this.selfWrites.set(abs, Date.now() + SELF_WRITE_MS);
    try { await fs.writeFile(abs, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code === 'EEXIST') throw new Error(`already exists: ${relPath}`); throw error; }
    assertCurrent(this, owner); guard();
    return this.read(relPath);
  }

  async rename(fromRel, toRel, { guard = () => {} } = {}) {
    if (this.sealed) return sealedOps.renamePath(this, fromRel, toRel, guard);
    const owner = capture(this);
    const from = this.resolve(fromRel);
    const to = this.resolve(toRel);
    const sourcePermission = this.assertWritable(fromRel, { tree: true, metadata: true });
    const targetPermission = this.assertWritable(toRel, { tree: true, create: true, metadata: true, move: true, sourcePath: fromRel });
    const writable = () => {
      guard();
      this.assertWritable(fromRel, { tree: true, metadata: true, policyHash: sourcePermission.policyHash });
      this.assertWritable(toRel, { tree: true, create: true, metadata: true, move: true, sourcePath: fromRel, policyHash: targetPermission.policyHash });
    };
    writable();
    if (from === this.root || to === this.root) throw new Error('Cannot rename the vault root');
    // Never onto another file: `fs.rename` would replace it silently. A change of case only
    // is the same file on macOS's file system, and is allowed.
    if (from.toLowerCase() !== to.toLowerCase()) {
      const taken = await fs.access(to).then(() => true, () => false);
      if (taken) throw new Error(`“${path.basename(toRel)}” already exists`);
    }
    writable(); await fs.mkdir(path.dirname(to), { recursive: true });
    this.selfWrites.set(from, Date.now() + SELF_WRITE_MS);
    this.selfWrites.set(to, Date.now() + SELF_WRITE_MS);
    assertCurrent(this, owner); this.resolve(fromRel); this.resolve(toRel); writable();
    await fs.rename(from, to);
    assertCurrent(this, owner);
    const snapshot = this.snapshots.get(fromRel);
    this.snapshots.delete(fromRel);
    if (snapshot) this.snapshots.set(toRel, snapshot);
  }

  /** Moves to the OS trash via the caller (Electron's shell), never an unlink. */
  async pathFor(relPath) {
    if (this.sealed) throw new Error('A sealed vault has no file on disk; use vault.trash');
    const abs = this.resolve(relPath);
    if (abs === this.root) throw new Error('Cannot trash the vault root');
    return abs;
  }

  #watch() {
    if (!this.root) return;
    const watchedRoot = this.root;
    this.watcher = fsSync.watch(this.root, { recursive: true }, (_event, filename) => {
      if (!filename || this.root !== watchedRoot) return;
      const abs = path.resolve(this.root, filename);
      const until = this.selfWrites.get(abs);
      if (until && Date.now() < until && this.hideOwnWrites) return; // our own write, echoing back
      if (until && Date.now() >= until) this.selfWrites.delete(abs);
      if (filename.split(path.sep).some((part) => part.startsWith('.') || SKIP_DIRS.has(part))) return;
      // Which paths changed, for listeners that need them (a shared vault's sync); the tree
      // ignores the argument and simply redraws.
      this.watchPaths.add(filename.split(path.sep).join('/'));
      clearTimeout(this.watchTimer);
      this.watchTimer = setTimeout(() => {
        this.watchTimer = null;
        const paths = [...this.watchPaths];
        this.watchPaths.clear();
        if (this.root === watchedRoot) this.onExternalChange?.(paths);
      }, 250);
    });
    this.watcher.on('error', () => {
      // A watcher dying must not take the app with it; the tree can still be refreshed by hand.
      this.watcher = null;
    });
  }
}

Object.assign(Vault.prototype, require('./vaultIo'));

module.exports = { Vault, TEXT_EXT };
