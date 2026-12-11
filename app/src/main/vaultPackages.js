'use strict';
/*
 * Whole vaults as `.integravault` packages (plan 06 §5.9): export the open vault (sealed by default with a passphrase
 * or the recovery key), import one as a new encrypted vault, or import its files into a new folder of this vault.
 *
 * Export lists what the person can read now: a sealed vault's manifest already records each file's size and sha256,
 * so the package is written in one streamed pass; a plain folder is hashed first. Hidden paths and Recently deleted
 * are left out. Import never overwrites: names already taken get the shared numbered form, and nothing is written
 * until the package's manifest has been checked (container.js); a failed import removes only what it created.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writePackage, readPackage } = require('./packages/container');
const { numbered } = require('./collab/paths');

const hidden = (rel) => rel.split('/').some((part) => part.startsWith('.'));

async function plainEntries(vault) {
  const out = [];
  const walk = async (nodes) => {
    for (const n of nodes) {
      if (hidden(n.path)) continue;
      if (n.kind === 'dir') { await walk(n.children || []); continue; }
      const bytes = await vault.readBytes(n.path, { unlimited: true });
      out.push({ path: n.path, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), read: () => vault.readBytes(n.path, { unlimited: true }) });
    }
  };
  await walk(await vault.tree(''));
  return out;
}

/** Write the open vault to `file`; `secret` is { passphrase } or { recoveryKey }, or null for an unsealed package. */
async function exportVault({ vault, file, secret, title, appVersion }) {
  if (!vault.isOpen) throw new Error('Open a vault first');
  const backend = vault.sealed;
  const entries = backend
    ? backend.list('').filter((f) => !hidden(f.path)).map((f) => ({ path: f.path, size: f.size, sha256: backend.stat(f.path).sha256, read: () => backend.read(f.path) }))
    : await plainEntries(vault);
  const manifest = await writePackage(file, { kind: 'vault', title: title || vault.displayName(), appVersion }, entries, secret);
  return { files: manifest.entries.length, file };
}

/**
 * Import `file` into `backend` under `folder` ('' = the vault's top). Returns { title, files, renamed }.
 * `onManifest` sees the checked manifest first and may throw to cancel before anything is written.
 */
async function importInto({ backend, file, secret, folder = '', onManifest }) {
  const written = [];
  const renamed = [];
  let title = '';
  try {
    await readPackage(file, {
      expectKind: 'vault', secret,
      onManifest: async (m) => { title = m.title; await onManifest?.(m); },
      onEntry: async ({ path: rel }, bytes) => {
        let target = folder ? `${folder}/${rel}` : rel;
        if (backend.exists(target)) {
          let n = 2; while (backend.exists(numbered(target, n))) n += 1;
          renamed.push({ from: target, to: numbered(target, n) }); target = numbered(target, n);
        }
        await backend.write(target, bytes);
        written.push(target);
      },
    });
  } catch (error) {
    for (const p of written.reverse()) await backend.remove(p).catch(() => {}); // only what this import created
    throw error;
  }
  return { title, files: written.length, renamed };
}

/** Open `file` as a brand-new encrypted vault in `dir` (which must not hold a vault). */
async function openAsNewVault({ keys, file, secret, dir }) {
  // Only a folder this creates may be removed if the import fails, so it must not exist yet (or be empty).
  const present = await fs.readdir(dir).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (present && present.length) throw new Error('Choose a new, empty folder for the vault');
  const backend = await keys.createVault(dir);
  try { return { backend, ...(await importInto({ backend, file, secret })) }; }
  catch (error) { await backend.close().catch(() => {}); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); throw error; }
}

module.exports = { exportVault, importInto, openAsNewVault };
