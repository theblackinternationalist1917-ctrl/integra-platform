'use strict';
/**
 * `Vault` over a sealed backend (plan 06 §5.3): the same operations as the plain-folder code in
 * vault.js, with logical vault-relative paths in and sealed objects underneath. Nothing here
 * touches a path on disk, so the note guard (conflict on a moved file) is re-expressed over
 * content, as vault.js does for plain files.
 */
const path = require('node:path');
const { cleanLogical } = require('./sealed/sealedBackend');
const { capture, assertCurrent } = require('./vaultBoundary');
const { NOTE_BYTES } = require('./noteRead');

const TEXT_EXT = new Set(['.md', '.markdown', '.txt']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.obsidian', '.integra']);
/** A path with a NUL can never reach `fs`: a caller that still joins `resolve()` into a disk call fails closed. */
const MARK = '\0sealed';

/** The stand-in for an absolute path. It validates (so permission checks keep working) but names no file. */
function resolve(vault, relPath) {
  if (relPath === '') return vault.root;
  try { return `${vault.root}${path.sep}${MARK}${path.sep}${cleanLogical(relPath)}`; }
  catch { throw new Error(`path escapes the vault: ${relPath}`); }
}

function notFound(rel) { return Object.assign(new Error(`ENOENT: no such file, '${rel}'`), { code: 'ENOENT' }); }

/** The nested tree under `relDir`, shaped exactly as the plain walk returns it. */
function tree(vault, relDir = '') {
  const backend = vault.sealed;
  const base = relDir ? `${cleanLogical(relDir)}/` : '';
  const top = { children: new Map(), mtimeMs: 0 };
  const hidden = (name) => name.startsWith('.') || SKIP_DIRS.has(name);
  const dirOf = (parts, mtimeMs = 0) => {
    let cur = top;
    parts.forEach((name, i) => {
      if (!cur.children.has(name)) {
        const rel = `${base}${parts.slice(0, i + 1).join('/')}`;
        cur.children.set(name, { kind: 'dir', name, path: rel, mtimeMs: 0, birthtimeMs: 0, children: new Map() });
      }
      cur = cur.children.get(name);
      cur.mtimeMs = Math.max(cur.mtimeMs, mtimeMs); cur.birthtimeMs = cur.mtimeMs;
    });
    return cur;
  };
  for (const file of backend.list(relDir)) {
    const parts = file.path.slice(base.length).split('/');
    if (parts.some(hidden)) continue;
    const name = parts.pop();
    const ext = path.extname(name).toLowerCase();
    dirOf(parts, file.mtime).children.set(name, {
      kind: 'file', name, path: file.path, mtimeMs: file.mtime, size: file.size, birthtimeMs: file.mtime,
      ext, editable: TEXT_EXT.has(ext),
    });
  }
  for (const folder of backend.folders()) {
    if (!folder.startsWith(base) || folder === relDir) continue;
    const parts = folder.slice(base.length).split('/');
    if (!parts.some(hidden)) dirOf(parts);
  }
  const finish = (node) => [...node.children.values()]
    .map((n) => (n.kind === 'dir' ? { ...n, children: finish(n) } : n))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
  vault.assertReadable();
  return finish(top);
}

async function readNote(vault, rel) {
  const backend = vault.sealed;
  const owner = capture(vault);
  const entry = backend.stat(rel);
  if (!entry) throw notFound(rel);
  if (entry.size > NOTE_BYTES) throw new Error('Note is too large to open safely');
  const content = (await backend.read(rel)).toString('utf8');
  assertCurrent(vault, owner);
  const record = { content, mtimeMs: entry.mtime, size: entry.size };
  vault.snapshots.set(rel, record);
  return { path: rel, content, mtimeMs: record.mtimeMs };
}

async function current(vault, rel) {
  if (!vault.sealed.exists(rel)) return null;
  return (await vault.sealed.read(rel)).toString('utf8');
}

/** Same contract as `Vault.write`: `{ ok, mtimeMs }`, or `{ ok: false, conflict }` when the note moved. */
async function writeNote(vault, rel, content, guard) {
  const owner = capture(vault);
  vault.notePath(rel);
  const permission = vault.assertWritable(rel);
  const writable = () => { guard(); return vault.assertWritable(rel, { policyHash: permission.policyHash }); };
  writable();
  const snapshot = vault.snapshots.get(rel);
  if (snapshot) {
    const disk = await current(vault, rel);
    if (disk !== null && disk !== snapshot.content)
      return { ok: false, conflict: { path: rel, diskContent: disk, mineContent: content, detectedAt: Date.now() } };
  }
  assertCurrent(vault, owner); writable();
  const stat = await vault.sealed.write(rel, content, { mtime: Date.now() });
  assertCurrent(vault, owner);
  vault.snapshots.set(rel, { content, mtimeMs: stat.mtime, size: stat.size });
  return { ok: true, mtimeMs: stat.mtime };
}

async function createNote(vault, rel, content, guard) {
  const owner = capture(vault);
  vault.notePath(rel);
  const permission = vault.assertWritable(rel, { create: true });
  const writable = () => vault.assertWritable(rel, { create: true, policyHash: permission.policyHash });
  guard(); writable();
  if (vault.sealed.exists(rel)) throw new Error(`already exists: ${rel}`);
  await vault.sealed.write(rel, content, { mtime: Date.now() });
  assertCurrent(vault, owner); guard();
  return vault.read(rel);
}

async function renamePath(vault, from, to, guard) {
  const owner = capture(vault);
  vault.resolve(from); vault.resolve(to);
  const a = vault.assertWritable(from, { tree: true, metadata: true });
  const b = vault.assertWritable(to, { tree: true, create: true, metadata: true, move: true, sourcePath: from });
  const writable = () => {
    guard();
    vault.assertWritable(from, { tree: true, metadata: true, policyHash: a.policyHash });
    vault.assertWritable(to, { tree: true, create: true, metadata: true, move: true, sourcePath: from, policyHash: b.policyHash });
  };
  writable();
  if (!from || !to) throw new Error('Cannot rename the vault root');
  if (vault.sealed.exists(to) || vault.sealed.isFolder(to)) throw new Error(`“${path.basename(to)}” already exists`);
  assertCurrent(vault, owner); writable();
  await vault.sealed.move(from, to);
  assertCurrent(vault, owner);
  const snapshot = vault.snapshots.get(from);
  vault.snapshots.delete(from);
  if (snapshot) vault.snapshots.set(to, snapshot);
}

module.exports = { MARK, TEXT_EXT, SKIP_DIRS, resolve, tree, readNote, writeNote, createNote, renamePath, notFound };
