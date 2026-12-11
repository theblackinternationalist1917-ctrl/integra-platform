'use strict';
/*
 * Sharing plans, offered to the window: export to a file, import from one (picked, or opened from
 * Finder), and the community hub (goals/community.js) — browse, add, publish.
 *
 * The page names a plan or a hub entry, never a path: every file is chosen in a system dialog
 * here, and each side is shown what the file holds before anything is written. A hub plan, or a
 * file that matches one, says so in its confirmation; a file the hub has removed is warned about.
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, ipcMain, shell } = require('electron');
const share = require('./goals/share');
const { community, uploadPage, hubPage, slug, LIMITS } = require('./goals/community');
const { sendToWindow } = require('./windowEvents');
const { capture, assertCurrent } = require('./vaultBoundary');
const { externalWriteGuard } = require('./externalWriteGuard');

const names = (list) => (list.length > 6 ? `${list.slice(0, 6).join(', ')} and ${list.length - 6} more` : list.join(', '));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const skippedLines = (skipped) => (skipped.length ? [`\nLeft out: ${skipped.map((s) => `${s.name} (${s.why})`).join('; ')}.`] : []);

/** What an export will hold, for the sender to read before choosing where it goes. */
function exportDetail(s) {
  return [
    'The file will hold:',
    `• ${plural(s.goals, 'goal')}, with descriptions, and dates counted from the day it is imported`,
    ...(s.sets ? [`• ${plural(s.sets, 'problem set')} with answers, so they can be taken without AI. Integra keeps answers out of sight until a set is submitted, but the file itself is not locked.`] : []),
    ...(s.sources.length ? [`• The text the plan was written from: ${names(s.sources)}`] : []),
    ...(s.files.length ? [`• Copies of ${plural(s.files.length, 'attached file')}: ${names(s.files)}`] : []),
    '\nNot included: your progress, attempts and scores, notes on goals, what you typed to create the plan, and where your files are on this computer.',
    ...skippedLines(s.skipped),
  ].join('\n');
}

/** What an import will add, where its files will go, and where it came from. */
function importDetail(s, where, from) {
  return [
    ...(from?.listed ? [`From the community hub: “${from.title}” by @${from.author}, reviewed before it was listed.\n`] : []),
    ...(from?.removed ? [`Removed from the community hub: ${from.reason}.\n`] : []),
    `• ${plural(s.goals, 'goal')}, dated from today`,
    ...(s.sets ? [`• ${plural(s.sets, 'problem set')}, ready to take`] : []),
    ...(s.sources.length ? [`• Source text: ${names(s.sources)}`] : []),
    ...(s.files.length ? [`• ${plural(s.files.length, 'file')}, saved to ${where || 'Integra’s own storage'}: ${names(s.files)}`] : []),
    ...skippedLines(s.skipped),
    '\nThis plan was made by someone else. Read its notes and files as you would anything downloaded.',
  ].join('\n');
}

function registerSharing({ store, vault, getWindow, showApp, loadState, changed, writePermission }) {
  const hub = community({ cacheDir: store.dir });
  const str = (v) => String(v ?? '');

  // --- out ------------------------------------------------------------------------------------

  async function packed(planId) {
    const original = await store.raw(str(planId)), plan = store.resolveOverview ? await store.resolveOverview(original) : original;
    const vaults = [...(vault.isOpen ? [vault.root] : []), ...((await loadState()).recentVaults || [])];
    return share.pack(plan, await store.material(plan.id), { vaults });
  }

  async function saveAs(pkg, name) {
    const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
      title: 'Export plan', buttonLabel: 'Export', defaultPath: path.join(app.getPath('documents'), `${name}.${share.EXT}`),
      filters: [{ name: 'Integra plan', extensions: [share.EXT] }],
    });
    if (canceled || !filePath) return null;
    const writable = externalWriteGuard(writePermission, filePath, { create: true, metadata: true });
    writable();
    await fs.promises.writeFile(filePath, share.encode(pkg));
    return filePath;
  }

  ipcMain.handle('goals:export', async (_e, planId) => {
    const { pkg, summary } = await packed(planId);
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['Export…', 'Cancel'], defaultId: 0, cancelId: 1,
      message: `Share “${summary.title}” as a file?`, detail: exportDetail(summary),
    });
    if (response !== 0) return null;
    const file = await saveAs(pkg, share.titleName(summary.title));
    return file && { name: path.basename(file) };
  });

  // Publishing is Obsidian's way: the file goes to the hub's GitHub repository as a proposal, which
  // a maintainer reviews. Integra saves the file under the name the hub expects and opens GitHub's
  // upload page; the person's own GitHub account does the rest.
  ipcMain.handle('goals:publish', async (_e, planId) => {
    const page = uploadPage();
    if (!page) throw new Error('The community hub is not set up in this copy of Integra yet');
    const { pkg, summary } = await packed(planId);
    if (share.encode(pkg).length > LIMITS.plan) throw new Error('This plan is over the hub’s 25 MB limit; attach fewer or smaller files');
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['Save and open GitHub…', 'Cancel'], defaultId: 0, cancelId: 1,
      message: `Publish “${summary.title}” to the community?`,
      detail: `${exportDetail(summary)}\n\nPublishing puts the plan in a public GitHub repository, where anyone can download it, under your GitHub name. `
        + 'You need a free GitHub account.\n\nIntegra saves the file, then opens GitHub’s upload page: drag the file in, keep its name, and choose “Propose changes”. '
        + 'A check runs on it straight away; once a maintainer has reviewed it, it appears under Community for everyone.',
    });
    if (response !== 0) return null;
    const file = await saveAs(pkg, slug(summary.title));
    if (!file) return null;
    shell.showItemInFolder(file);
    await shell.openExternal(page);
    return { name: path.basename(file) };
  });

  // --- in -------------------------------------------------------------------------------------

  /** A plan file's bytes in: checked, shown to the person with where it came from, added only if they say so. */
  async function importBytes(bytes, { from } = {}) {
    const unpacked = share.unpack(bytes);
    const origin = from || await hub.recognise(bytes).catch(() => null);
    const owner = vault.isOpen ? capture(vault) : null;
    const root = owner?.root || null;
    const where = root && `a new folder “${await share.folderFor(root, unpacked.input.title)}” in ${path.basename(root)}`;
    const removed = origin?.removed;
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: removed ? 'warning' : 'question',
      buttons: removed ? ['Cancel', 'Add anyway'] : ['Add plan', 'Cancel'], defaultId: 0, cancelId: removed ? 0 : 1,
      message: removed ? `“${unpacked.summary.title}” was removed from the community hub` : `Add “${unpacked.summary.title}” to your plans?`,
      detail: importDetail(unpacked.summary, where, origin),
    });
    if (response !== (removed ? 1 : 0)) return null;
    if (owner) assertCurrent(vault, owner);
    else if (vault.isOpen) throw new Error('Vault changed; try importing again');
    const permission = root && unpacked.files.length ? vault.assertWritable('', { create: true }) : null;
    const guard = (file, options) => {
      if (!root) return;
      assertCurrent(vault, owner);
      vault.assertWritable(path.relative(root, file).split(path.sep).join('/'), { ...options, policyHash: permission.policyHash });
    };
    const done = await share.install(store, unpacked, { vaultRoot: root, guard });
    changed();
    return { id: done.id, folder: done.folder && root ? path.relative(root, done.folder).split(path.sep).join('/') : null };
  }

  async function importFile(file) {
    const { size } = await fs.promises.stat(file);
    if (size > share.LIMITS.packed) throw new Error('This file is larger than a shared plan can be');
    return importBytes(await fs.promises.readFile(file));
  }

  ipcMain.handle('goals:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Import a plan', buttonLabel: 'Import', defaultPath: app.getPath('downloads'),
      filters: [{ name: 'Integra plan', extensions: [share.EXT] }], properties: ['openFile'],
    });
    return canceled || !filePaths[0] ? null : importFile(filePaths[0]);
  });

  // The hub: its list, and one of its plans added — only the file that was reviewed.
  ipcMain.handle('goals:community', () => hub.list());
  ipcMain.handle('goals:openHub', () => (hubPage() ? shell.openExternal(hubPage()) : null));
  ipcMain.handle('goals:communityAdd', async (_e, id) => {
    const { bytes, entry } = await hub.download(str(id));
    return importBytes(bytes, { from: { listed: true, ...entry } });
  });

  // A plan file opened from Finder (double-clicked, or dropped on the dock icon). It waits for a
  // vault's window to have loaded — every launch starts at the launcher — then goes through the
  // same confirmation as Import, and Goals opens at the new plan.
  const opened = [];
  let draining = false;
  const windowReady = () => { const win = getWindow(); return win && !win.isDestroyed() && !win.webContents.isLoading() ? win : null; };
  async function drain() {
    if (draining || !opened.length || !windowReady()) return;
    draining = true;
    try {
      for (let file = opened.shift(); file; file = opened.shift()) {
        const win = windowReady();
        if (!win) { opened.unshift(file); break; }
        win.show(); win.focus();
        try {
          const done = await importFile(file);
          if (done) sendToWindow(win, 'goals:focus', { planId: done.id });
        } catch (e) {
          await dialog.showMessageBox(win, { type: 'warning', message: `“${path.basename(file)}” was not imported`, detail: e.message });
        }
      }
    } finally { draining = false; }
  }
  // takeFocus may run while the main page is still loading. Drain again when
  // that page finishes, including reloads, so a cold desktop request cannot stall.
  app.on('browser-window-created', (_event, created) => created.webContents.on('did-stop-loading', drain));
  app.on('open-file', (event, file) => {
    if (!file.toLowerCase().endsWith(`.${share.EXT}`)) return;
    event.preventDefault();
    opened.push(file);
    if (windowReady()) drain(); else app.whenReady().then(() => { if (!getWindow()) showApp(); });
  });
  // Windows and Linux pass a double-clicked plan on the command line (desktopOpen.js).
  if (process.platform === 'win32' || process.platform === 'linux') require('./desktopOpen').installDesktopOpen(app).onPlan(file => {
    opened.push(file);
    if (windowReady()) drain(); else app.whenReady().then(() => { if (!getWindow()) showApp(); });
  });

  return { drain, importFile };
}

module.exports = { registerSharing };
