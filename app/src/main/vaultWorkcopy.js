'use strict';
/*
 * A sealed vault's plain working copy for the assistant's shell commands (plan 06 §5.4).
 *
 * The vault's folder is ciphertext, so a shell command cannot read it. The engine names notes or folders and the
 * directory it wants them in; this decrypts them there and nowhere else. The destination must be the `vault` folder
 * of one of the engine's own session workspaces under the system temp folder (`integra-session-*`), which the
 * engine wipes when the turn ends. Hidden paths are never copied; a copy is capped by file count and size.
 */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_FILES = 200;
const MAX_BYTES = 50 * 1024 * 1024;

async function realTmp() {
  try { return await fs.realpath(os.tmpdir()); } catch { return path.resolve(os.tmpdir()); }
}

// The destination, checked: <tmp>/integra-session-…/vault.
async function destination(dest) {
  if (typeof dest !== 'string' || !path.isAbsolute(dest)) throw new Error('Working copy needs an absolute destination');
  const parent = path.dirname(path.resolve(dest));
  if (path.basename(dest) !== 'vault' || !/^integra-session-/.test(path.basename(parent))) throw new Error('Working copy destination refused');
  const realParent = await fs.realpath(parent);
  const tmp = await realTmp();
  if (path.dirname(realParent) !== tmp && !realParent.startsWith(tmp + path.sep)) throw new Error('Working copy destination refused');
  return path.join(realParent, 'vault');
}

const hidden = (rel) => rel.split('/').some((part) => part.startsWith('.'));

/** Copy `paths` ('' = the whole vault) of the open sealed vault into `dest`. */
async function workcopy(vault, { paths, dest } = {}) {
  const backend = vault.sealed;
  if (!backend) throw new Error('This vault is a plain folder; commands can read it where it is');
  const root = await destination(dest);
  const wanted = (Array.isArray(paths) && paths.length ? paths : ['']).slice(0, MAX_FILES).map((p) => String(p || '').replace(/^\/+|\/+$/g, ''));
  const chosen = new Map();
  const skipped = [];
  for (const want of wanted) {
    const rows = want && backend.exists(want) ? [backend.stat(want)] : backend.list(want);
    if (!rows.length) skipped.push({ path: want, why: 'Not in the vault' });
    for (const row of rows) if (!hidden(row.path)) chosen.set(row.path, row);
  }
  const copied = [];
  let bytes = 0;
  for (const row of [...chosen.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (copied.length >= MAX_FILES) { skipped.push({ path: row.path, why: `More than ${MAX_FILES} files` }); continue; }
    if (bytes + row.size > MAX_BYTES) { skipped.push({ path: row.path, why: 'Over the 50 MB working-copy limit' }); continue; }
    const target = path.join(root, ...row.path.split('/'));
    if (!target.startsWith(root + path.sep)) { skipped.push({ path: row.path, why: 'Unsafe path' }); continue; }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, await backend.read(row.path), { flag: 'wx', mode: 0o600 });
    bytes += row.size;
    copied.push({ path: row.path, size: row.size });
  }
  return { copied, skipped };
}

module.exports = { workcopy, destination };
