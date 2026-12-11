'use strict';
/* Full access is unsafe anywhere overlapping collaborator-written files, even when a
 * shared folder is paused, moved, or opened without this Mac's private registration. */
const fs = require('node:fs/promises');
const path = require('node:path');

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

async function marked(dir) {
  try { await fs.lstat(path.join(dir, '.integra', 'shared.json')); return true; }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Windows answers ENOENT, not ENOTDIR, when `.integra` is a file: a malformed marker must still fail closed.
    const folder = await fs.lstat(path.join(dir, '.integra')).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (folder && !folder.isDirectory()) throw new Error('Malformed shared-vault marker');
    return false;
  }
}

// A registered folder that has since been deleted overlaps nothing on disk: compare where it was,
// through its nearest surviving parent. (A moved one still carries its .integra marker, which the
// walks below find.)
async function resolved(dir) {
  try { return await fs.realpath(dir); }
  catch (error) {
    const full = path.resolve(dir), parent = path.dirname(full);
    if (error.code !== 'ENOENT' || parent === full) throw error;
    return path.join(await resolved(parent), path.basename(dir));
  }
}

async function sharedScope(root, registry) {
  try {
    const real = await fs.realpath(root);
    const { vaults } = await registry.read();
    for (const entry of Object.values(vaults)) {
      const shared = await resolved(entry.root);
      if (inside(real, shared) || inside(shared, real)) return true;
    }
    for (let dir = real; ; dir = path.dirname(dir)) {
      if (await marked(dir)) return true;
      if (dir === path.dirname(dir)) break;
    }
    const pending = [real];
    while (pending.length) {
      const dir = pending.pop();
      const stat = await fs.lstat(dir);
      if (stat.isSymbolicLink()) continue;
      if (!stat.isDirectory()) throw new Error('Vault folder changed');
      if (await marked(dir)) return true;
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push(path.join(dir, entry.name));
      }
    }
    return false;
  } catch { return true; } // Unreadable or changed authority must never grant full access.
}

module.exports = { sharedScope };
