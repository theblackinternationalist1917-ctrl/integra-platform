'use strict';
/*
 * Content-addressed local storage, template references, and manifest validation for network libraries.
 * Kept independent of peer transfer (collab/libraryTransfer.js) and network mutations (collab/network.js)
 * so both can read local objects and references without circular dependencies.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const NETWORK_ROOT = 'network';
const HASH = /^[0-9a-f]{64}$/;
const PART = 1024 * 1024;
const REF = /\.integraref$/i;
const MAX_FILES = 100000;
const MAX_FILE = 64 * 1024 ** 3;
const MAX_MANIFEST = 32 * 1024 ** 2;
const DESKTOP_BUDGET = 2 * 1024 ** 3;
let defaultBudget = DESKTOP_BUDGET;
const setBudget = bytes => { defaultBudget = bytes; };
// Integra's own document types travel too: a template lands in someone's own vault, not a shared one.
const EXTRA = /\.(docx|xlsx|pptx|csv|slides|svg|json|canvas|integraboard|integraplan|integracourse|integraatlas)$/i;

const sha = () => crypto.createHash('sha256');
const hex = bytes => sha().update(bytes).digest('hex');

/** A portable path inside a template: what a vault can hold and every platform can create. */
function templatePath(rel) {
  const { cleanPath, cleanFolder, kindOf } = require('../collab/paths');
  if (typeof rel !== 'string' || cleanFolder(rel) !== rel) return false;
  return Boolean(kindOf(rel) && cleanPath(rel) === rel) || EXTRA.test(rel);
}

class LibraryStore {
  constructor(root, { budget = DESKTOP_BUDGET } = {}) { Object.assign(this, { root, budget }); this.writing = new Map(); }
  file(hash) { if (!HASH.test(hash)) throw new Error('Invalid library object'); return path.join(this.root, 'objects', hash.slice(0, 2), hash); }
  part(hash) { if (!HASH.test(hash)) throw new Error('Invalid library object'); return path.join(this.root, 'incoming', hash); }
  async size(hash) { try { const s = await fs.stat(this.file(hash)); return s.isFile() ? s.size : null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  async #dir(file) { await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); }
  async #hashFile(file) {
    const handle = await fs.open(file, 'r'), digest = sha(), buffer = Buffer.alloc(PART);
    let size = 0;
    try { for (;;) { const { bytesRead } = await handle.read(buffer, 0, PART, size); if (!bytesRead) break; digest.update(buffer.subarray(0, bytesRead)); size += bytesRead; } }
    finally { await handle.close(); }
    return { sha256: digest.digest('hex'), size };
  }
  async #adopt(temp, expected = null) {
    const { sha256, size } = await this.#hashFile(temp);
    if (expected && (expected.sha256 !== sha256 || expected.size !== size)) { await fs.rm(temp, { force: true }); return null; }
    const target = this.file(sha256); await this.#dir(target);
    await fs.rename(temp, target);
    return { sha256, size };
  }
  #temp() { return path.join(this.root, 'incoming', `.new-${process.pid}-${crypto.randomBytes(8).toString('hex')}`); }
  /** A snapshot of a file on disk. A clone where the disk supports it (APFS), so publishing costs no space. */
  async putFile(abs) {
    const flags = require('node:fs').constants?.COPYFILE_FICLONE || 0;
    return this.putCopy(temp => fs.copyFile(abs, temp, flags));
  }
  /** A snapshot written by `copy(temp)` — e.g. a vault copying one of its files out through its own seam. */
  async putCopy(copy) {
    const temp = this.#temp(); await this.#dir(temp);
    try { await copy(temp); return await this.#adopt(temp); } catch (e) { await fs.rm(temp, { force: true }); throw e; }
  }
  async putBytes(bytes) {
    const sha256 = hex(bytes), target = this.file(sha256);
    if (await this.size(sha256) === bytes.length) return { sha256, size: bytes.length };
    const temp = this.#temp(); await this.#dir(temp);
    await fs.writeFile(temp, bytes, { mode: 0o600 });
    await this.#dir(target); await fs.rename(temp, target);
    return { sha256, size: bytes.length };
  }
  async read(hash, max = MAX_MANIFEST) {
    const size = await this.size(hash);
    if (size == null) return null;
    if (size > max) throw new Error('This file is too large to open here; add the template to a vault instead');
    const bytes = await fs.readFile(this.file(hash));
    if (hex(bytes) !== hash) { await fs.rm(this.file(hash), { force: true }); return null; }
    this.touch(hash);
    return bytes;
  }
  async range(hash, start, length) {
    const handle = await fs.open(this.file(hash), 'r'), out = Buffer.alloc(length);
    try { let at = 0; while (at < length) { const { bytesRead } = await handle.read(out, at, length - at, start + at); if (!bytesRead) break; at += bytesRead; } return out.subarray(0, length); }
    finally { await handle.close(); }
  }
  touch(hash) { const now = new Date(); fs.utimes(this.file(hash), now, now).catch(() => {}); }
  async received(hash) { try { return (await fs.stat(this.part(hash))).size; } catch (e) { if (e.code === 'ENOENT') return 0; throw e; } }
  /** Appends one part of a file being fetched; parts arrive in order (one fetch per file at a time). */
  async append(hash, offset, bytes) {
    const file = this.part(hash); await this.#dir(file);
    if (offset !== await this.received(hash)) throw new Error('A library file arrived out of order');
    const handle = await fs.open(file, 'a', 0o600);
    try { let at = 0; while (at < bytes.length) { const { bytesWritten } = await handle.write(bytes, at, bytes.length - at); if (!bytesWritten) throw new Error('Short write'); at += bytesWritten; } }
    finally { await handle.close(); }
  }
  async restart(hash) { await fs.rm(this.part(hash), { force: true }); }
  /** True once a fetched file matches its hash and is in the store; a damaged one is discarded. */
  async complete(hash, size) { return Boolean(await this.#adopt(this.part(hash), { sha256: hash, size })); }
  async pins() { try { const list = JSON.parse(await fs.readFile(path.join(this.root, 'pins.json'), 'utf8')); return new Set(Array.isArray(list) ? list.filter(h => HASH.test(h)) : []); } catch { return new Set(); } }
  async pin(hashes) {
    const pins = await this.pins(); for (const h of hashes) pins.add(h);
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = this.#temp(); await this.#dir(temp); await fs.writeFile(temp, JSON.stringify([...pins]), { mode: 0o600 }); await fs.rename(temp, path.join(this.root, 'pins.json'));
  }
  async #objects() {
    const out = [], base = path.join(this.root, 'objects');
    let shards = []; try { shards = await fs.readdir(base); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const shard of shards) {
      let names = []; try { names = await fs.readdir(path.join(base, shard)); } catch { continue; }
      for (const name of names) if (HASH.test(name)) { try { const s = await fs.stat(path.join(base, shard, name)); out.push({ hash: name, size: s.size, used: s.mtimeMs }); } catch {} }
    }
    return out;
  }
  /** Drops what no current template names, then trims fetched (unpinned) objects to the budget, oldest first. */
  async tidy(referenced, keep = new Set()) {
    const pins = await this.pins(), objects = await this.#objects(), stillPinned = new Set([...pins].filter(h => referenced.has(h)));
    for (const o of objects) if (!referenced.has(o.hash) && !keep.has(o.hash)) await fs.rm(this.file(o.hash), { force: true });
    if (stillPinned.size !== pins.size) { await fs.rm(path.join(this.root, 'pins.json'), { force: true }); await this.pin(stillPinned); }
    const cached = objects.filter(o => referenced.has(o.hash) && !stillPinned.has(o.hash) && !keep.has(o.hash)).sort((a, b) => a.used - b.used);
    let total = cached.reduce((n, o) => n + o.size, 0);
    for (const o of cached) { if (total <= this.budget) break; await fs.rm(this.file(o.hash), { force: true }); total -= o.size; }
    let parts = []; try { parts = await fs.readdir(path.join(this.root, 'incoming')); } catch {}
    for (const name of parts) if (!HASH.test(name) || !referenced.has(name)) await fs.rm(path.join(this.root, 'incoming', name), { force: true }).catch(() => {});
  }
}

function validRef(ref) {
  return ref && typeof ref === 'object' && !Array.isArray(ref) && Object.keys(ref).length === 4 && ref.v === 1 && HASH.test(ref.manifest)
    && Number.isSafeInteger(ref.files) && ref.files >= 0 && ref.files <= MAX_FILES && Number.isSafeInteger(ref.bytes) && ref.bytes >= 0;
}

/** The template reference a vault-template resource carries, or null for an older inline package. */
function parseRef(item) {
  const file = item?.kind === 'vault-template' && item.files?.length === 1 && REF.test(item.files[0].path) ? item.files[0] : null;
  if (!file) return null;
  try { const ref = JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')); return validRef(ref) ? ref : null; } catch { return null; }
}

/** Old builds read it as one small file, so their index validation still accepts a library holding references. */
function refFile(title, ref) {
  const name = require('./libraryFiles').cleanTitle(title).replace(/[<>"|?*]/g, ' ').trim() || 'Template';
  return { path: `${name}.integraref`, base64: Buffer.from(JSON.stringify({ v: 1, manifest: ref.manifest, files: ref.files, bytes: ref.bytes })).toString('base64') };
}

function parseManifest(bytes, ref) {
  let m; try { m = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('This template’s file list is damaged'); }
  if (!m || m.v !== 1 || !Array.isArray(m.files) || m.files.length !== ref.files) throw new Error('This template’s file list is damaged');
  const seen = new Set(); let bytesTotal = 0;
  for (const f of m.files) {
    if (!f || !templatePath(f.path) || !HASH.test(f.sha256) || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > MAX_FILE) throw new Error('This template’s file list is damaged');
    const key = f.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error('This template’s file list is damaged');
    seen.add(key); bytesTotal += f.size;
  }
  if (bytesTotal !== ref.bytes) throw new Error('This template’s file list is damaged');
  return m.files.map(({ path: p, size, sha256 }) => ({ path: p, size, sha256 }));
}

function storeFor(shared) {
  const budget = shared.libraryBudget ?? defaultBudget;
  return (shared.libraryStore ||= new LibraryStore(path.join(shared.dataDir, shared.id, 'library'), { budget }));
}

// Parsed file lists by manifest hash, per store: what a device can serve is what its own store holds.
const parsed = new WeakMap();
const cache = shared => { const store = storeFor(shared); if (!parsed.has(store)) parsed.set(store, new Map()); return parsed.get(store); };
function remember(shared, hash, files) { const m = cache(shared); m.set(hash, files); if (m.size > 64) m.delete(m.keys().next().value); }

function refs(shared) {
  const out = [];
  if (!shared.docs.index.share.has(NETWORK_ROOT)) return out;
  for (const [key, item] of shared.docs.index.getMap(NETWORK_ROOT)) if (key !== 'profile') { const ref = parseRef(item); if (ref) out.push(ref); }
  return out;
}

/** Every object a current template names that this device can know of: manifests, and the files of manifests it holds. */
async function referenced(shared) {
  const store = storeFor(shared), out = new Set();
  for (const ref of refs(shared)) {
    out.add(ref.manifest);
    let files = cache(shared).get(ref.manifest);
    if (!files) { const bytes = await store.read(ref.manifest).catch(() => null); if (bytes) { try { files = parseManifest(bytes, ref); remember(shared, ref.manifest, files); } catch {} } }
    for (const f of files || []) out.add(f.sha256);
  }
  return out;
}

module.exports = {
  NETWORK_ROOT, HASH, PART, MAX_FILES, MAX_FILE, MAX_MANIFEST, hex, setBudget,
  LibraryStore, storeFor, cache, remember, templatePath, parseRef, refFile, validRef, parseManifest, referenced,
};
