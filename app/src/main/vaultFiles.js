'use strict';
/*
 * The file explorer's operations on the vault: new folders, duplicates, moves, imports, and
 * the two hand-offs to macOS (reveal in Finder, open in the default app).
 *
 * Every path is vault-relative and goes through `vault.resolve`, which refuses anything
 * outside the vault. Nothing here overwrites: a name that is taken gets " 2", " 3" … the way
 * Finder does it, and a move onto an existing name is refused rather than replacing it.
 * Deleting stays where it was — `vault:trash`, to the OS Trash, never an unlink.
 */
const path = require('node:path');
const { capture, assertCurrent } = require('./vaultBoundary');
const { writeGuard } = require('./writeGuard');

/** `dir/Name.md`, or `dir/Name 2.md`, `dir/Name 3.md` … whichever is free first. */
async function freeName(vault, relDir, name) {
  const owner = capture(vault);
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n += 1) {
    const candidate = path.posix.join(relDir, n === 1 ? name : `${stem} ${n}${ext}`); // vault paths use `/` everywhere
    const taken = await vault.exists(candidate);
    assertCurrent(vault, owner);
    if (!taken) return candidate;
  }
}

async function mkdir(vault, relDir, name = 'New folder') {
  const owner = capture(vault);
  const rel = await freeName(vault, relDir, name);
  const writable = writeGuard(vault, rel, { create: true, metadata: true, tree: true });
  assertCurrent(vault, owner);
  writable();
  await vault.mkdirp(rel);
  assertCurrent(vault, owner);
  return rel;
}

/** A copy beside the original, named "Name copy" as Finder does. */
async function duplicate(vault, rel) {
  const owner = capture(vault);
  const ext = path.extname(rel);
  const stem = path.posix.basename(rel, ext);
  const target = await freeName(vault, path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel), `${stem} copy${ext}`);
  const writable = writeGuard(vault, target, { create: true, metadata: true, tree: true });
  assertCurrent(vault, owner);
  writable();
  await vault.copy(rel, target);
  assertCurrent(vault, owner);
  return target;
}

/** Move each of `rels` into `relDir`. Returns `[{ from, to }]` for the ones that moved. */
async function move(vault, rels, relDir) {
  const owner = capture(vault);
  const moved = [];
  const dest = vault.resolve(relDir);
  for (const rel of rels) {
    assertCurrent(vault, owner);
    const from = vault.resolve(rel);
    // A folder cannot go inside itself, and a file already there has nowhere to go.
    if (dest === from || dest.startsWith(from + path.sep)) continue;
    const to = path.posix.join(relDir, path.posix.basename(rel));
    if (to === rel) continue;
    if (await vault.exists(to)) throw new Error(`“${path.posix.basename(rel)}” already exists in that folder`);
    assertCurrent(vault, owner);
    await vault.rename(rel, to);
    moved.push({ from: rel, to });
  }
  return moved;
}

/** Copy files dragged in from Finder into `relDir`, renaming rather than replacing. */
async function importFiles(vault, absPaths, relDir) {
  const owner = capture(vault);
  const out = [];
  for (const src of absPaths) {
    if (!path.isAbsolute(src)) continue;
    const rel = await freeName(vault, relDir, path.basename(src));
    const writable = writeGuard(vault, rel, { create: true, metadata: true, tree: true });
    assertCurrent(vault, owner);
    writable();
    await vault.importFrom(src, rel);
    assertCurrent(vault, owner);
    out.push(rel);
  }
  return out;
}

module.exports = { mkdir, duplicate, move, importFiles, freeName };
