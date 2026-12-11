'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { legacyPath, pathKey } = require('./paths');
const { readPrivateJson, writePrivateJson } = require('./privateFile');
const { openNoFollow } = require('../noFollow');
const { constants } = require('node:fs');
const { capture, assertCurrent } = require('../vaultBoundary');
const ID = /^[0-9a-f]{32}$/;
const STAGE = /^\.integra\/layout\/[0-9a-f-]{36}\.(md|markdown|txt|pdf|png|jpe?g|gif|webp|avif|bmp|mp3|m4a|wav|ogg|flac|mp4|m4v|mov)$/i;
const LIMIT = 64 * 1024 * 1024;
const stat = async (vault, name) => {
  try { return await fs.lstat(vault.resolve(name)); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
};
async function syncMove(vault, from, to, current) {
  if (process.platform === 'win32') return; // Native directory flush is not exposed by Node on Windows.
  const handle = await openNoFollow(vault.resolve(to), constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
  const parents = new Set();
  for (const rel of [from, to]) {
    let dir = path.posix.dirname(rel);
    for (;;) { parents.add(dir === '.' ? '' : dir); if (dir === '.') break; dir = path.posix.dirname(dir); }
  }
  for (const rel of parents) {
    current(); let dir;
    try { dir = await fs.open(vault.resolve(rel), 'r'); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue; throw error; }
    try { await dir.sync(); } finally { await dir.close(); }
  }
  current();
}
/** A private intent survives generation replacement as well as process restart.
 * Sources are staged before targets are placed, so swaps and ancestor moves cannot
 * overwrite another identity. No directory containing bytes is removed. */
async function relocate({ vault, docs, store, onDisk, localDir = store.dir, guard, rename }, disk, problems) {
  const owner = capture(vault), current = () => { assertCurrent(vault, owner); guard(); };
  const journal = path.join(localDir, 'layout-moves.json');
  const saved = await readPrivateJson(journal, 'shared layout recovery', LIMIT); current();
  const moves = new Map(), recovered = new Set();
  for (const move of saved.moves || []) {
    if (!move || !ID.test(move.id) || !legacyPath(move.from) || !STAGE.test(move.stage)
      || (move.target && !legacyPath(move.target)) || (move.phase && !['planned', 'placing'].includes(move.phase)) || moves.has(move.id)) throw new Error('Invalid shared layout recovery');
    move.phase ||= move.target ? 'placing' : 'planned';
    moves.set(move.id, move);
  }
  const persist = () => { current(); return writePrivateJson(journal, { moves: [...moves.values()] }, LIMIT, current); };
  const repath = (id, rel) => {
    onDisk.set(id, rel);
    const record = store.synced(id);
    if (record) store.setSynced(id, { ...record, path: rel });
  };
  const fail = (id, rel, error) => { current(); problems.set(id, { path: rel, reason: String(error?.message || error) }); };
  // Recover the exact identity from an interrupted rename before interpreting any
  // missing source as a local deletion or any leftover stage as a new file.
  for (const [id, move] of moves) {
    try {
      const staged = await stat(vault, move.stage); current();
      if (staged?.isFile()) {
        repath(id, move.stage);
        disk.set(move.stage, { path: move.stage, mtimeMs: staged.mtimeMs, size: staged.size });
      }
      else if (move.phase === 'placing' && move.target && (await stat(vault, move.target))?.isFile()) {
        current(); await syncMove(vault, move.stage, move.target, current); repath(id, move.target); recovered.add(id);
      } else if (move.phase === 'planned' && (await stat(vault, move.from))?.isFile()) {
        current(); repath(id, move.from); recovered.add(id);
      } else throw new Error('An interrupted layout move needs recovery; its file is kept out of automatic deletion');
    } catch (error) { fail(id, docs.layout().get(id) || move.from, error); }
  }
  if (recovered.size) {
    await store.flush(); current();
    for (const id of recovered) moves.delete(id);
    await persist();
  }
  const tree = docs.namespace(), layout = tree.files, planned = [];
  for (const [id, want] of layout) {
    if (moves.has(id) || problems.has(id)) continue;
    const have = onDisk.get(id), file = have && disk.get(have);
    if (!file) continue;
    if (have === want) {
      if (file.path === want || (await stat(vault, want))) continue;
    }
    const actual = file.path, extension = actual.slice(actual.lastIndexOf('.'));
    const move = { id, from: actual, stage: `.integra/layout/${crypto.randomUUID()}${extension}`, phase: 'planned' };
    moves.set(id, move); planned.push(move);
  }
  // Persist the batch before moving any source, avoiding a full-journal rewrite
  // for each leaf in a large subtree move.
  if (planned.length) await persist();
  for (const move of planned) {
    try {
      await rename(move.from, move.stage, disk); current();
      await syncMove(vault, move.from, move.stage, current); repath(move.id, move.stage);
    } catch (error) { fail(move.id, layout.get(move.id), error); }
  }
  let placing = false;
  for (const [id, move] of moves) {
    if (problems.has(id) || !layout.has(id)) continue;
    move.target = layout.get(id); move.phase = 'placing'; placing = true;
  }
  if (placing) await persist();
  // Remove only empty, obsolete parents after every source has been staged. These
  // may be the former subtree of a file now moving to its own ancestor path.
  const obsolete = new Set();
  for (const move of moves.values()) {
    const parts = move.from.split('/'); parts.pop();
    while (parts.length) { obsolete.add(parts.join('/')); parts.pop(); }
  }
  for (const rel of [...obsolete].sort((a, b) => b.split('/').length - a.split('/').length)) {
    if (tree.directories.has(pathKey(rel))) continue;
    try { current(); await fs.rmdir(vault.resolve(rel)); current(); }
    catch (error) {
      current();
      if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code))
        problems.set(`directory:${rel}`, { path: rel, reason: String(error.message || error) });
    }
  }
  const completed = new Set();
  for (const [id, move] of [...moves]) {
    const want = layout.get(id);
    if (!want || problems.has(id)) {
      if (!problems.has(id)) problems.set(id, { path: move.from, reason: 'A staged file no longer has a live identity; its original bytes are retained for recovery' });
      continue;
    }
    try {
      const staged = await stat(vault, move.stage); current();
      if (!staged?.isFile()) throw new Error('The staged layout file needs recovery');
      await rename(move.stage, want, disk); current(); await syncMove(vault, move.stage, want, current); repath(id, want);
      completed.add(id);
    } catch (error) { fail(id, want, error); }
  }
  if (completed.size) {
    await store.flush(); current();
    for (const id of completed) moves.delete(id);
    await persist();
  }
  for (const move of moves.values()) {
    disk.delete(move.stage);
    const have = onDisk.get(move.id); if (have) disk.delete(have);
  }
  return new Set(problems.keys());
}
module.exports = { relocate };
