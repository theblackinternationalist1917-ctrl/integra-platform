'use strict';
/*
 * Where saves land (Settings → Vaults → Saving): pages saved from the web browser, and news items saved as notes.
 * Each is a folder inside whichever vault is open, kept with the app's preferences. Empty means the built-in default:
 * for web pages, ask each time; for news, `News` (beside the feed sets, which the window never lists).
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const KEYS = { web: 'webSaveFolder', news: 'newsSaveFolder' };
const DEFAULTS = { web: '', news: 'News' };

/** A typed folder as a clean vault-relative path ('' for none). Throws on one that would leave the vault. */
function cleanFolder(text) {
  const parts = String(text ?? '').replace(/\\/g, '/').split('/').map((s) => s.trim()).filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..' || /[\0-\x1f<>:"|?*]/.test(p))) throw new Error('Choose a folder inside the vault');
  const out = parts.join('/');
  if (out.length > 200) throw new Error('That folder path is too long');
  return out;
}

/** The folder saves of `kind` ('web' or 'news') go to, from saved preferences. '' means ask. */
function saveFolder(prefs, kind) {
  try { return cleanFolder(prefs?.[KEYS[kind]]) || DEFAULTS[kind]; } catch { return DEFAULTS[kind]; }
}

/** `prefs:pickFolder`: the system chooser at the open vault, answered as a vault-relative folder. */
function registerSaveFolders({ ipcMain, dialog, getWindow, vault }) {
  ipcMain.handle('prefs:pickFolder', async () => {
    if (!vault.isOpen) throw new Error('Open a vault first');
    if (vault.sealed) throw new Error('This vault is encrypted: type the folder instead');
    const root = await fs.realpath(vault.plainRoot());
    const picked = await dialog.showOpenDialog(getWindow(), { title: 'Choose a folder in this vault', defaultPath: root, properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const rel = path.relative(root, await fs.realpath(picked.filePaths[0]));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('Choose a folder inside the current vault');
    return rel.split(path.sep).join('/');
  });
}

module.exports = { cleanFolder, saveFolder, registerSaveFolders, KEYS };
