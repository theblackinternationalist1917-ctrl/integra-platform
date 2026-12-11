'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { legacyFolder, cleanFolder, pathKey, portableFolder } = require('./paths');
const { readPrivateJson, writePrivateJson } = require('./privateFile');
const STAGE = /^\.integra\/layout-directories\/[0-9a-f-]{36}$/;
const inside = (parent, child) => pathKey(child) === pathKey(parent) || pathKey(child).startsWith(`${pathKey(parent)}/`);
async function stat(vault, rel) {
  try { return await fs.lstat(vault.resolve(rel)); } catch (e) { if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(e.code)) return null; throw e; }
}
async function syncParents(vault, from, to, guard) {
  if (process.platform === 'win32') return;
  const dirs = new Set();
  for (const rel of [from, to]) for (let d = path.posix.dirname(rel); ; d = path.posix.dirname(d)) { dirs.add(d === '.' ? '' : d); if (d === '.') break; }
  for (const rel of dirs) {
    guard(); let handle;
    try { handle = await fs.open(vault.resolve(rel), 'r'); await handle.sync(); }
    catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; }
    finally { await handle?.close(); }
  }
  guard();
}
async function transaction(context, move, persist) {
  const { vault, guard } = context;
  const staged = await stat(vault, move.stage); guard();
  if (!staged && move.phase === 'placing' && (await stat(vault, move.to))?.isDirectory()) return;
  if (!staged) {
    await vault.rename(move.from, move.stage, { guard }); guard(); await syncParents(vault, move.from, move.stage, guard);
  }
  move.phase = 'placing'; await persist();
  await vault.rename(move.stage, move.to, { guard }); guard(); await syncParents(vault, move.stage, move.to, guard);
}
async function journal(context) {
  const file = path.join(context.localDir, 'layout-directories.json');
  const saved = await readPrivateJson(file, 'shared directory recovery', 16 * 1024 * 1024); context.guard();
  const moves = saved.moves || [];
  if (!Array.isArray(moves) || moves.some(m => !legacyFolder(m?.from) || !cleanFolder(m?.to) || !STAGE.test(m?.stage)
    || !['planned', 'placing'].includes(m?.phase))) throw new Error('Invalid shared directory recovery');
  return { moves, persist: () => writePrivateJson(file, { moves }, 16 * 1024 * 1024, context.guard) };
}
async function recoverDirectories(context, problems) {
  const state = await journal(context);
  for (const move of [...state.moves]) {
    try { await transaction(context, move, state.persist); state.moves.splice(state.moves.indexOf(move), 1); await state.persist(); }
    catch (error) { context.guard(); problems.set(`directory:${move.from}`, { path: move.to, reason: error.message, recoveryPath: move.stage }); }
  }
  return state.moves;
}
function holdDirectoryFiles(moves, docs, onDisk, problems) {
  for (const [id, rel] of docs.layout()) for (const m of moves) {
    if (inside(m.from, rel) || inside(m.to, rel) || (onDisk.get(id) && inside(m.from, onDisk.get(id))))
      problems.set(id, { path: rel, reason: 'A directory move is waiting for recovery', recoveryPath: m.stage });
  }
}
async function spellDirectories(context, problems) {
  const { vault, docs, onDisk, guard } = context, state = await journal(context), tree = docs.namespace();
  const disk = await require('./folder').scan(vault); guard();
  for (const raw of [...disk.directoryPaths].sort((a, b) => a.split('/').length - b.split('/').length)) {
    const portable = portableFolder(raw); if (!portable || !tree.directories.has(pathKey(portable))) continue;
    const to = tree.directory(raw);
    let from = raw;
    guard(); if (from === to || state.moves.some(m => inside(m.from, from))) continue;
    if ([...onDisk].some(([id, have]) => inside(from, have) && have !== tree.files.get(id))) continue;
    const source = await stat(vault, from), target = await stat(vault, to); guard();
    if (!source?.isDirectory()) continue;
    const same = target && ((source.ino !== 0 && target.dev === source.dev && target.ino === source.ino)
      || await fs.realpath(vault.resolve(from)) === await fs.realpath(vault.resolve(to))); guard();
    if (same && from.normalize('NFC') === to.normalize('NFC')) continue;
    if (!same) {
      // On a case-sensitive filesystem, files already moved individually. Preserve
      // every unshared byte in an old alias; remove only empty obsolete aliases.
      try { guard(); await fs.mkdir(vault.resolve(to), { recursive: true }); guard(); await fs.rmdir(vault.resolve(from)); }
      catch (e) { guard(); if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(e.code)) problems.set(`directory:${from}`, { path: to, reason: e.message }); }
      continue;
    }
    from = path.relative(vault.realRoot, await fs.realpath(vault.resolve(from))).split(path.sep).join('/'); guard();
    const move = { from, to, stage: `.integra/layout-directories/${crypto.randomUUID()}`, phase: 'planned' };
    state.moves.push(move); await state.persist();
    try { await transaction(context, move, state.persist); state.moves.splice(state.moves.indexOf(move), 1); await state.persist(); }
    catch (error) { guard(); problems.set(`directory:${from}`, { path: to, reason: error.message, recoveryPath: move.stage }); }
  }
  return state.moves;
}
module.exports = { recoverDirectories, spellDirectories, holdDirectoryFiles };
