'use strict';
/*
 * The folder side of the bridge: listing, reading and writing files through a hardened
 * `Vault` (containment, no-follow opens, generation checks), for notes and for the binary
 * files a vault carries.
 */
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openNoFollow } = require('../noFollow');
const { capture, assertCurrent } = require('../vaultBoundary');
const { kindOf, pathKey, legacyPath, legacyFolder, numbered, whyNotCarried, BLOB_MAX } = require('./paths');

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const missing = (error) => error?.code === 'ENOENT' || /no such file/i.test(String(error?.message));

/** Every carried file in the folder: `pathKey → {path, mtimeMs, size}`. */
/**
 * The folder's files a shared vault carries, by path key. Files of a carried kind whose path it
 * cannot carry (a name too long…) are left out — and, given `skipped`, named there with the
 * reason, so the person can be told rather than the file being touched. (Files too large to share
 * stay in: a shared file that has grown too large is not a deleted one.)
 */
async function scan(vault, skipped = null) {
  const out = new (require('./diskFiles').DiskFiles)();
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.kind === 'dir') {
        const rel = node.path.split(path.sep).join('/');
        if (legacyFolder(rel)) { out.directoryPaths.add(rel); out.directories.add(pathKey(rel)); if (!node.children?.length) out.emptyFolders.add(rel); }
        walk(node.children || []);
      }
      else {
        const rel = node.path.split(path.sep).join('/');
        if (!kindOf(rel)) continue;
        const why = legacyPath(rel) ? '' : whyNotCarried(rel);
        if (why) { skipped?.set(rel, why); continue; }
        out.set(rel, { path: rel, mtimeMs: node.mtimeMs, size: node.size });
      }
    }
  };
  walk(await vault.tree());
  return out;
}

/** A note's text, or null when it is not there. */
async function readText(vault, relPath) {
  try { return (await vault.read(relPath)).content; } catch (error) { if (missing(error)) return null; throw error; }
}

/** The stat that goes with bytes readBytes read or writeBytes wrote — not a later one (bridge.js `#agree`). */
const statOf = new WeakMap();

async function readBytes(vault, relPath) {
  const abs = fsSync.realpathSync.native(vault.resolve(relPath));
  const handle = await openNoFollow(abs, fsSync.constants.O_RDONLY | fsSync.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > BLOB_MAX) throw new Error(`${relPath} is too large to share`);
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) throw new Error(`${relPath} changed while reading`);
    statOf.set(bytes, { mtimeMs: stat.mtimeMs, size: stat.size });
    return bytes;
  } finally { await handle.close(); }
}

/** Bytes into place the way media.js stores an attachment: exclusive private temp, then rename. */
async function writeBytes(vault, relPath, bytes, { guard = () => {} } = {}) {
  const owner = capture(vault);
  const abs = vault.resolve(relPath);
  guard();
  await fs.mkdir(path.dirname(abs), { recursive: true });
  assertCurrent(vault, owner); vault.resolve(relPath);
  const current = await fs.lstat(abs).catch(() => null);
  if (current && (!current.isFile() || current.nlink > 1)) throw new Error(`Refusing to replace ${relPath}`);
  const temp = path.join(path.dirname(abs), `.integra-${crypto.randomUUID()}.tmp`);
  try {
    guard();
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    const stat = await fs.stat(temp); // the private temp: no other writer, and the rename keeps its dates
    assertCurrent(vault, owner); vault.resolve(relPath); guard();
    await fs.rename(temp, abs);
    statOf.set(bytes, { mtimeMs: stat.mtimeMs, size: stat.size });
  } finally { await fs.rm(temp, { force: true }); }
}

const exists = (vault, relPath) => fs.lstat(vault.resolve(relPath)).then(() => true, () => false);

/** Keep a version that cannot be merged beside the note, so nothing typed is lost. */
async function conflictCopy(vault, relPath, content, { guard = () => {} } = {}) {
  const label = require('./portablePaths').suffixedPath(relPath, 'conflicted copy');
  let candidate = label;
  for (let n = 2; await exists(vault, candidate); n += 1) { guard(); candidate = require('./portablePaths').suffixedPath(label, n); }
  guard(); await vault.create(candidate, content, { guard });
}

/** Moves a file aside, under its "(conflicted copy)" name, exactly as it is (bytes and dates); returns that name. */
async function setAside(vault, relPath, { guard = () => {} } = {}) {
  const label = require('./portablePaths').suffixedPath(relPath, 'conflicted copy');
  let candidate = label;
  for (let n = 2; await exists(vault, candidate); n += 1) { guard(); candidate = require('./portablePaths').suffixedPath(label, n); }
  guard(); await vault.rename(relPath, candidate, { guard });
  return candidate;
}

module.exports = { scan, readText, readBytes, writeBytes, statOf, conflictCopy, setAside, exists, sha, missing };
