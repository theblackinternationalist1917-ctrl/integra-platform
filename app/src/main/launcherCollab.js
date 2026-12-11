'use strict';
/*
 * The launch window's shared-vault pages: Create (Just me or Shared) finishes here, Join
 * reads an invite and makes the folder, and an `integra://join/…` link opens Join already
 * filled in — never joining by itself: the person still chooses a name and a folder.
 *
 * Every handler is the launcher's own (`handle` checks the sender is the launch window),
 * named `launcher:*` as the IPC sender check requires.
 */
const { app, dialog } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { decodeInvite, cleanAlias, LINK } = require('./collab/keys');

function registerLauncherCollab({ handle, collab, offered, networks, handOff, show, getLauncher }) {
  let pendingInvite = null;

  /** A link clicked in Mail or Messages: remembered, and the launch window shows Join. */
  const receive = (url) => {
    if (typeof url !== 'string' || !url.toLowerCase().startsWith(LINK) || url.length > 600) return;
    pendingInvite = url;
    const win = show();
    if (win && !win.webContents.isLoading()) win.webContents.send('launcher:invite');
  };
  app.on('open-url', (event, url) => { event.preventDefault(); receive(url); });
  if (process.platform === 'win32' || process.platform === 'linux') require('./desktopOpen').installDesktopOpen(app).onInvite(receive);
  // On Windows the installer registers integra:// (package-windows.js); this keeps it pointing at this copy.
  if (app.isPackaged && process.platform !== 'linux') app.setAsDefaultProtocolClient('integra');

  handle('launcher:pendingInvite', () => { const url = pendingInvite; pendingInvite = null; return url; });

  /** What an invite is for, before anything is made: its vault's name, or why it will not do. */
  handle('launcher:inspectInvite', (text) => {
    return require('./collabCodesIpc').inspect(text);
  });

  handle('launcher:alias', async () => (await collab.service.registry.read()).alias || '');

  /** Join: a new folder, named for the vault, wherever the person puts it; then open it. */
  handle('launcher:join', async (invite, alias) => {
    if (networks) { try { const id = await networks.networks.join({ invite, alias }); networks.open(id); return { ok: true, id }; } catch (error) { return { ok: false, error: error.message }; } }
    let decoded, name;
    try { decoded = decodeInvite(invite); name = cleanAlias(alias); } catch (error) { return { ok: false, error: error.message }; }
    if (decoded.direct) return { ok: false, error: 'That is a contact code. Open a vault, then join it there.' };
    const result = await dialog.showSaveDialog(getLauncher(), {
      title: `Join “${decoded.name}”`, buttonLabel: 'Join', nameFieldLabel: 'Folder name',
      defaultPath: path.join(app.getPath('documents'), decoded.name.replace(/[/:\\]/g, '-')),
      properties: ['createDirectory'],
    });
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
    const root = result.filePath;
    try { await fs.mkdir(root); } catch (error) {
      return { ok: false, error: error.code === 'EEXIST' ? `${path.basename(root)} already exists. Choose a new folder to join into.` : error.message };
    }
    try {
      await collab.service.join({ invite, root, alias: name });
    } catch (error) {
      await fs.rm(root, { recursive: true, force: true }).catch(() => {});
      return { ok: false, error: error.message };
    }
    offered.add(root);
    return handOff(root);
  });

  /** After Create or Auto made a folder: make it shared, when that was the choice. */
  return async function shareNew(root, alias) {
    await collab.service.createShared({ root, name: path.basename(root), alias: cleanAlias(alias) });
  };
}

module.exports = { registerLauncherCollab };
