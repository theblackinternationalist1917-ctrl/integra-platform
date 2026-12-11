'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { cleanAlias } = require('./collab/keys');

/** Settings creates a new folder chosen natively; it never adopts an existing vault. */
function registerSharedVaultCreation({ ipcMain, dialog, clipboard, documents, getWindow, vault, service, open }) {
  let creating = false;
  ipcMain.handle('collab:create', async (_event, alias) => {
    const name = cleanAlias(alias);
    if (creating) throw new Error('A shared vault is already being created');
    creating = true;
    const owner = { root: vault.root, generation: vault.generation, isOpen: vault.isOpen };
    const recheck = () => {
      if (vault.root !== owner.root || vault.generation !== owner.generation || vault.isOpen !== owner.isOpen)
        throw new Error('Vault changed; try again');
    };
    let created = null;
    try {
      const result = await dialog.showSaveDialog(getWindow(), {
        title: 'Create a shared vault', buttonLabel: 'Create shared vault', nameFieldLabel: 'Vault name',
        defaultPath: path.join(documents, 'New Shared Vault'), properties: ['createDirectory'],
      });
      if (result.canceled || !result.filePath) return null;
      recheck();
      const root = result.filePath;
      if (!path.isAbsolute(root)) throw new Error('Choose an absolute folder location');
      const permission = service.permission(path.dirname(root), path.basename(root), { create: true, tree: true });
      if (!permission.allowed || permission.shared) throw new Error(permission.reason || 'Choose a location outside existing shared vaults');
      try { await fs.mkdir(root); }
      catch (error) { if (error.code === 'EEXIST') throw new Error('That folder already exists. Choose a new name for the shared vault.'); throw error; }
      created = root;
      recheck();
      const { invite } = await service.createShared({ root, name: path.basename(root), alias: name });
      recheck();
      const opened = await open(root, recheck);
      clipboard.writeText(invite);
      return opened;
    } catch (error) {
      // Preserve any created/registered folder rather than recursively deleting data
      // that could have appeared while asynchronous sharing or opening was in progress.
      if (created) throw new Error(`${error.message}. The new folder remains at ${created}.`);
      throw error;
    } finally { creating = false; }
  });
}

module.exports = { registerSharedVaultCreation };
