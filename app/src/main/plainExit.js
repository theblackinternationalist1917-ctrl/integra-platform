'use strict';
/*
 * The deliberate ways plain files leave a sealed vault (plan 06 §5.6), each named and wiped as stated:
 *   exportCopy  "Export a copy…": a file or folder written where the person chooses (Reveal in Finder has
 *               nothing to reveal in an encrypted vault).
 *   OpenCopies  "Open in default app": a plain temporary copy under the app's cache folder, watched; when the
 *               other app saves it, Integra offers to bring the change back. Wiped on quit, after 24 hours,
 *               and at the next launch for any a crash left behind.
 * Nothing else writes the vault's content in the clear.
 */
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { capture, assertCurrent } = require('./vaultBoundary');
const { freeName } = require('./vaultFiles');
const { writeGuard } = require('./writeGuard');

const KEEP_MS = 24 * 3600 * 1000;
const SETTLE_MS = 800;

async function copyOut(vault, rel, target) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const out = fsSync.createWriteStream(target, { mode: 0o600 });
  try {
    for await (const piece of vault.readStream(rel)) if (!out.write(piece)) await new Promise((r) => out.once('drain', r));
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (error) { out.destroy(); throw error; }
}

async function copyFolder(vault, nodes, rel, target) {
  await fs.mkdir(target, { recursive: true });
  for (const node of nodes) {
    const to = path.join(target, node.name);
    if (node.kind === 'dir') await copyFolder(vault, node.children || [], node.path, to);
    else await copyOut(vault, node.path, to);
  }
}

/** → the path written, or null if the person cancelled. */
async function exportCopy({ vault, dialog, window, rel }) {
  const owner = capture(vault);
  const info = await vault.stat(rel);
  const name = path.posix.basename(rel) || 'Vault';
  assertCurrent(vault, owner);
  if (!info.isDirectory) {
    const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: name });
    if (canceled || !filePath) return null;
    await copyOut(vault, rel, filePath);
    return filePath;
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Export here' });
  if (canceled || !filePaths?.[0]) return null;
  let target = path.join(filePaths[0], name);
  for (let n = 2; await fs.access(target).then(() => true, () => false); n += 1) target = path.join(filePaths[0], `${name} ${n}`);
  await copyFolder(vault, await vault.tree(rel), rel, target);
  return target;
}

class OpenCopies {
  /** `confirm(file)` is the usual outside-open check (returns the approved path); `open(file)` hands it to the system. */
  constructor({ dir, dialog, getWindow, confirm, open, watch = (file, cb) => fsSync.watch(file, cb), keepMs = KEEP_MS, settleMs = SETTLE_MS }) {
    Object.assign(this, { dir, dialog, getWindow, confirm, open, watch, keepMs, settleMs });
    this.live = new Set();
  }

  /** At launch: nothing owns what an earlier run left in the cache folder, so all of it goes. */
  sweep() { return fs.rm(this.dir, { recursive: true, force: true }); }

  async openCopy(vault, rel) {
    const owner = capture(vault);
    const base = (await vault.stat(rel)).version;
    const folder = path.join(this.dir, crypto.randomBytes(8).toString('hex'));
    const file = path.join(folder, path.posix.basename(rel));
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const copy = { folder, timer: null, watcher: null, asking: false, change: null };
    this.live.add(copy);
    try {
      await copyOut(vault, rel, file);
      assertCurrent(vault, owner);
      const approved = await this.confirm(file);
      copy.timer = setTimeout(() => this.wipe(copy), this.keepMs);
      copy.timer.unref?.();
      copy.watcher = this.watch(file, () => {
        clearTimeout(copy.change);
        copy.change = setTimeout(() => this.offerBack(vault, owner, rel, file, base, copy), this.settleMs);
        copy.change.unref?.();
      });
      await this.open(approved);
    } catch (error) { await this.wipe(copy); throw error; }
  }

  /** "Drag out" (⌥-drag a file from the tree): a plain copy the system drags to wherever it is dropped. → its path. */
  async stageDrag(vault, rel) {
    const owner = capture(vault);
    const folder = path.join(this.dir, `drag-${crypto.randomBytes(8).toString('hex')}`);
    const file = path.join(folder, path.posix.basename(rel));
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const copy = { folder, timer: setTimeout(() => this.wipe(copy), this.keepMs), watcher: null, change: null };
    copy.timer.unref?.();
    this.live.add(copy);
    try { await copyOut(vault, rel, file); assertCurrent(vault, owner); } catch (error) { await this.wipe(copy); throw error; }
    return file;
  }

  async offerBack(vault, owner, rel, file, base, copy) {
    if (copy.asking) return;
    copy.asking = true;
    try {
      assertCurrent(vault, owner);
      const { response } = await this.dialog.showMessageBox(this.getWindow(), {
        type: 'question', buttons: ['Not now', 'Bring changes back'], defaultId: 1, cancelId: 0,
        message: `Bring changes to “${path.posix.basename(rel)}” back into the vault?`,
      });
      if (response !== 1) return;
      const bytes = await fs.readFile(file);
      assertCurrent(vault, owner);
      const current = (await vault.stat(rel).catch(() => null))?.version;
      // The vault's file moved on while the other app had its copy: keep both, never overwrite.
      const target = current === base ? rel : await freeName(vault, path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel), editedName(rel));
      const writable = writeGuard(vault, target, { create: target !== rel });
      writable();
      await vault.writeBytes(target, bytes);
    } catch { /* the vault closed, locked or changed: the copy is wiped on quit; nothing is lost */ } finally { copy.asking = false; }
  }

  async wipe(copy) {
    clearTimeout(copy.timer); clearTimeout(copy.change);
    try { copy.watcher?.close(); } catch { /* already closed */ }
    this.live.delete(copy);
    await fs.rm(copy.folder, { recursive: true, force: true });
  }

  /** On quit: every copy still around. */
  closeAll() { return Promise.all([...this.live].map((copy) => this.wipe(copy))); }
}

function editedName(rel) {
  const ext = path.posix.extname(rel);
  return `${path.posix.basename(rel, ext)} (edited copy)${ext}`;
}

module.exports = { exportCopy, OpenCopies };
