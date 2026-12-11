'use strict';
/*
 * The window's calls for vault packages (plan 06 §5.9), behind ipcSecurity like every other channel.
 *
 *   packages:export  { passphrase | null }  → save dialog, then the open vault written as `.integravault`
 *   packages:pick    {}                     → open dialog; returns { token, name, sealed } — the path stays here
 *   packages:open    { token, passphrase }  → a new encrypted vault from the package, in a folder the person names;
 *                                             returns its root (already remembered, so the window can switch to it)
 *   packages:import  { token, passphrase }  → the package's files into "Imported/<title>" of the open vault
 *
 * The window never sends paths, only the token for a file the person chose in a dialog this module showed.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { exportVault, importInto, openAsNewVault } = require('./vaultPackages');
const { isSealed, MAGIC } = require('./packages/seal');

const FILTER = [{ name: 'Integra vault package', extensions: ['integravault'] }];
const secretOf = (input) => (input?.passphrase ? { passphrase: String(input.passphrase).slice(0, 1024) } : null);

function registerPackages({ ipcMain, dialog, app, getWindow, vault, keys, rememberVault }) {
  const picked = new Map(); // token -> file chosen in a dialog here

  ipcMain.handle('packages:export', async (_e, input) => {
    if (!vault.isOpen) throw new Error('Open a vault first');
    const name = vault.displayName();
    const result = await dialog.showSaveDialog(getWindow(), { title: 'Export vault', buttonLabel: 'Export', defaultPath: path.join(app.getPath('documents'), `${name}.integravault`), filters: FILTER });
    if (result.canceled || !result.filePath) return null;
    return exportVault({ vault, file: result.filePath, secret: secretOf(input), title: name, appVersion: app.getVersion() });
  });

  ipcMain.handle('packages:pick', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: 'Import vault', buttonLabel: 'Choose', properties: ['openFile'], filters: FILTER, defaultPath: app.getPath('documents') });
    if (result.canceled || !result.filePaths[0]) return null;
    return remember(result.filePaths[0]);
  });

  async function remember(file) {
    const handle = await fs.open(file, 'r');
    const head = Buffer.alloc(MAGIC.length);
    try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
    const token = crypto.randomBytes(16).toString('hex');
    picked.set(token, file);
    return { token, name: path.basename(file, path.extname(file)), sealed: isSealed(head) };
  }

  const fileOf = (input) => {
    const file = picked.get(input?.token);
    if (!file) throw new Error('Choose the package again');
    return file;
  };

  ipcMain.handle('packages:open', async (_e, input) => {
    const file = fileOf(input);
    const result = await dialog.showSaveDialog(getWindow(), { title: 'Where should the new vault go?', buttonLabel: 'Create vault', defaultPath: path.join(app.getPath('documents'), path.basename(file, '.integravault')), properties: ['createDirectory'] });
    if (result.canceled || !result.filePath) return null;
    const { backend, files, renamed } = await openAsNewVault({ keys: await keys, file, secret: secretOf(input), dir: result.filePath });
    await backend.close();
    picked.delete(input.token);
    await rememberVault(result.filePath);
    return { root: result.filePath, files, renamed: renamed.length };
  });

  ipcMain.handle('packages:import', async (_e, input) => {
    const file = fileOf(input);
    if (!vault.isOpen || !vault.sealed) throw new Error('Open an encrypted vault first');
    const title = path.basename(file, '.integravault').replace(/[/\\:]/g, ' ').trim() || 'Imported';
    const out = await importInto({ backend: vault.sealed, file, secret: secretOf(input), folder: `Imported/${title}` });
    picked.delete(input.token);
    return { files: out.files, folder: `Imported/${title}`, renamed: out.renamed.length };
  });

  // A package double-clicked in Finder (macOS open-file) or passed on the command line (Windows, Linux): remembered
  // here and handed to the window, which asks for the destination and passphrase.
  const waiting = [];
  const deliver = async () => {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.webContents.isLoading()) return;
    while (waiting.length) {
      const file = waiting.shift();
      try { win.webContents.send('packages:opened', await remember(file)); } catch { /* unreadable: nothing to offer */ }
    }
  };
  const take = (file) => { waiting.push(file); deliver(); };
  app.on('open-file', (event, file) => { if (!/\.integravault$/i.test(file)) return; event.preventDefault(); take(file); });
  app.on('browser-window-created', (_e, created) => created.webContents.on('did-stop-loading', deliver));
  if (process.platform === 'win32' || process.platform === 'linux') require('./desktopOpen').installDesktopOpen(app).onPackage?.(take);
  return { remember };
}

module.exports = { registerPackages };
