'use strict';
/*
 * Converting a plain folder into a sealed vault (plan 06 §5.6), one file at a time:
 *
 *   1. seal the file into a new object in a staging vault beside the folder;
 *   2. read the object back and compare its sha256 with a fresh read of the original;
 *   3. only then move the original into `<name> (unencrypted originals)` (a rename on the same
 *      volume: instant, and nothing is ever removed).
 *
 * Extra disk needed is the largest single file. Anything that cannot be converted stays where it
 * is with a reason. When every file is handled, the sealed vault's own files move into the folder
 * and the staging folder goes. An interrupted run leaves `<name> (encrypting)` with a marker; the
 * next call to `convertFolder` picks up where it stopped (a file already sealed but not yet moved
 * is verified again, then moved).
 */
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { cleanLogical } = require('./sealedBackend');
const { HEADER_FILE } = require('./header');
const { writeDurable } = require('../jsonFile');

const MARKER = 'integra-convert.json';
const MAX_FILE = 4 * 1024 ** 3;
const MAX_ENTRIES = 1_000_000;
/** What a sealed vault keeps at its top level (the lock file only exists while it is open). */
const VAULT_PARTS = ['README.txt', HEADER_FILE, 'objects', 'journal'];

const stagingOf = (source) => `${source} (encrypting)`;
const originalsOf = (source, n = 1) => `${source} (unencrypted originals)${n > 1 ? ` ${n}` : ''}`;

const exists = (p) => fs.lstat(p).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });
const sha = async (iterable) => { const h = crypto.createHash('sha256'); for await (const chunk of iterable) h.update(chunk); return h.digest('hex'); };

/** Every entry under `root` in a stable order: { rel, kind: 'file'|'dir'|'other', size, link }. Symlinks are never followed. */
async function* walk(root, rel = '') {
  let names;
  try { names = (await fs.readdir(path.join(root, rel))).sort(); } catch (error) { yield { rel, kind: 'unreadable', reason: error.code === 'EACCES' || error.code === 'EPERM' ? 'permission' : 'unreadable' }; return; }
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name;
    let st;
    try { st = await fs.lstat(path.join(root, r)); } catch { yield { rel: r, kind: 'unreadable', reason: 'unreadable' }; continue; }
    if (st.isDirectory()) { yield { rel: r, kind: 'dir' }; yield* walk(root, r); }
    else if (st.isFile()) yield { rel: r, kind: 'file', size: st.size, mtimeMs: st.mtimeMs };
    else yield { rel: r, kind: 'other', reason: st.isSymbolicLink() ? 'link' : 'special' };
  }
}

/** What the "Encrypt <name>?" sheet shows: counts, bytes, and what will be left in place. Reads nothing. */
async function inspectFolder(source) {
  const out = { files: 0, bytes: 0, skipped: [] };
  for await (const e of walk(source)) {
    if (e.kind === 'file') {
      if (e.size > MAX_FILE) out.skipped.push({ path: e.rel, reason: 'too-large' });
      else { out.files += 1; out.bytes += e.size; }
    } else if (e.reason) out.skipped.push({ path: e.rel, reason: e.reason });
    if (out.files + out.skipped.length > MAX_ENTRIES) throw Object.assign(new Error('That folder has too many files to encrypt in one go'), { code: 'too-many' });
  }
  return out;
}

/** An interrupted conversion of `source`, if one is waiting: { staging, originals } or null. */
async function interrupted(source) {
  try {
    const marker = JSON.parse(await fs.readFile(path.join(stagingOf(source), MARKER), 'utf8'));
    return typeof marker.originals === 'string' ? { staging: stagingOf(source), originals: marker.originals } : null;
  } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}

/** The folder of plain originals a finished conversion left beside `source`, or null. */
async function originalsBeside(source) {
  for (let n = 1; n < 100; n += 1) { const p = originalsOf(source, n); if (await exists(p)) return p; }
  return null;
}

/** The person's answer about the originals: 'trash' hands the folder to `trash` (shell.trashItem); 'keep' changes nothing. */
async function settleOriginals(source, choice, trash) {
  const folder = await originalsBeside(source);
  if (!folder || choice === 'keep') return { folder, trashed: false };
  if (choice !== 'trash' || typeof trash !== 'function') throw new Error('Choose Move to Trash or Keep beside the vault');
  await trash(folder);
  return { folder, trashed: true };
}

async function freeName(p) {
  if (!(await exists(p))) return p;
  const ext = path.extname(p); const stem = p.slice(0, p.length - ext.length);
  for (let n = 2; n < 10000; n += 1) { const c = `${stem} (${n})${ext}`; if (!(await exists(c))) return c; }
  throw new Error('Could not find a free name');
}

/**
 * Seals every file of `source`, verifying each before its original moves.
 * `service` has `createVault(dir)` and `openVault(dir)` (sealed/keyService.js). `signal` pauses (the run
 * stops between files; call again to resume). Returns { status: 'done'|'paused'|'retry'|'blocked', converted,
 * skipped: [{ path, reason }], originals, stagedAt }.
 */
async function convertFolder(source, { service, signal, onProgress = () => {} } = {}) {
  source = path.resolve(source);
  const staging = stagingOf(source);
  if (await exists(path.join(source, HEADER_FILE))) throw Object.assign(new Error('That folder is already encrypted'), { code: 'sealed' });
  const resumed = await interrupted(source);
  let originals;
  let backend;
  if (resumed) {
    originals = resumed.originals;
    backend = await service.openVault(staging);
  } else {
    if (await exists(staging)) throw Object.assign(new Error('A folder named like the working folder is already there'), { code: 'exists' });
    originals = await freeName(originalsOf(source));
    await fs.mkdir(staging);
    await writeDurable(path.join(staging, MARKER), `${JSON.stringify({ version: 1, originals }, null, 2)}\n`);
    backend = await service.createVault(staging);
  }
  const total = await inspectFolder(source).catch(() => ({ files: 0 }));
  const skipped = [];
  const dirs = [];
  let converted = 0;
  let bytes = 0;
  let paused = false;
  try {
    for await (const e of walk(source)) {
      if (signal?.aborted) { paused = true; break; }
      if (e.kind === 'dir') { dirs.push(e.rel); continue; }
      if (e.kind !== 'file') { skipped.push({ path: e.rel, reason: e.reason }); continue; }
      if (e.size > MAX_FILE) { skipped.push({ path: e.rel, reason: 'too-large' }); continue; }
      let logical;
      try { logical = cleanLogical(e.rel); } catch { skipped.push({ path: e.rel, reason: 'name' }); continue; }
      onProgress({ done: converted, total: total.files, current: e.rel, bytes });
      const why = await convertOne({ source, originals, backend, logical, entry: e });
      if (why) skipped.push({ path: e.rel, reason: why }); else { converted += 1; bytes += e.size; }
    }
    for (const dir of dirs) { try { cleanLogical(dir); await backend.mkdir(dir); } catch { /* an odd folder name is simply not recorded */ } }
  } catch (error) {
    await backend.close().catch(() => {});
    throw error;
  }
  await backend.close();
  if (paused) return { status: 'paused', converted, skipped, originals, stagedAt: staging };
  for (const dir of dirs.reverse()) await fs.rmdir(path.join(source, dir)).catch(() => {}); // only ever removes empty folders
  // A file that changed under us may well convert next time, so the run stays open for another go; the rest stay put for good.
  if (skipped.some((s) => s.reason === 'changed')) return { status: 'retry', converted, skipped, originals, stagedAt: staging };
  const finished = await finalize(source, staging);
  return { status: finished ? 'done' : 'blocked', converted, skipped, originals, stagedAt: finished ? null : staging };
}

/** Seals, verifies and moves one file. Returns a skip reason, or null when the original has moved. */
async function convertOne({ source, originals, backend, logical, entry }) {
  const abs = path.join(source, entry.rel);
  try {
    const before = await fs.lstat(abs);
    if (!before.isFile()) return 'changed';
    const have = backend.stat(logical);
    const original = await sha(createReadStream(abs));
    if (!have || have.sha256 !== original) await backend.write(logical, createReadStream(abs), { mtime: Math.round(before.mtimeMs) });
    const sealed = backend.stat(logical);
    const after = await fs.lstat(abs);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || sealed.size !== after.size) return 'changed';
    const fresh = await sha(createReadStream(abs));
    if (fresh !== sealed.sha256 || (await sha(backend.readStream(logical))) !== sealed.sha256) return 'changed';
    const target = path.join(originals, entry.rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(abs, await freeName(target));
    return null;
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') return 'permission';
    if (error.code === 'ENOENT') return 'changed';
    throw error;
  }
}

/** Moves the sealed vault's own files from the staging folder into `source`. False if a name is already taken there. */
async function finalize(source, staging) {
  for (const part of VAULT_PARTS) if (await exists(path.join(source, part))) return false;
  for (const part of VAULT_PARTS) await fs.rename(path.join(staging, part), path.join(source, part));
  await fs.rm(path.join(staging, MARKER), { force: true });
  await fs.rmdir(staging).catch(() => {}); // anything left in there stays, and is not ours to remove
  return true;
}

module.exports = { convertFolder, inspectFolder, interrupted, originalsBeside, settleOriginals, MAX_FILE };
