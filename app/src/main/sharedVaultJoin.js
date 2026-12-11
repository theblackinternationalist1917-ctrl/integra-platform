'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { decodeInvite, cleanAlias } = require('./collab/keys');
const { joinDirect, inspect } = require('./collabCodesIpc');

/** Join from the vault window, into a new folder chosen in the native dialog. */
function registerSharedVaultJoin({ ipcMain, dialog, documents, getWindow, vault, service, open }) {
  let joining = false;
  ipcMain.handle('collab:inspectInvite', (_event, text) => inspect(text));
  ipcMain.handle('collab:join', async (_event, invite, alias) => {
    const prefix = require('./networks/service').PREFIX;
    const code = typeof invite === 'string' && invite.startsWith(prefix) ? invite.slice(prefix.length) : invite;
    const decoded = decodeInvite(code), name = cleanAlias(alias);
    if (decoded.direct) return joinDirect(service, invite, name); // a contact code: a direct space, no folder to choose
    if (service.networks) return { network: true, id: await service.networks.join({ invite, alias: name }), name: decoded.name };
    if (joining) throw new Error('A shared vault is already being joined');
    joining = true;
    const owner = { root: vault.root, generation: vault.generation, isOpen: vault.isOpen };
    const recheck = () => {
      if (vault.root !== owner.root || vault.generation !== owner.generation || vault.isOpen !== owner.isOpen)
        throw new Error('Vault changed; try again');
    };
    let created = null;
    try {
      const result = await dialog.showSaveDialog(getWindow(), {
        title: `Join “${decoded.name}”`, buttonLabel: 'Join vault', nameFieldLabel: 'Folder name',
        defaultPath: path.join(documents, decoded.name.replace(/[/:\\]/g, '-')),
        properties: ['createDirectory'],
      });
      if (result.canceled || !result.filePath) return null;
      recheck();
      const root = result.filePath;
      if (!path.isAbsolute(root)) throw new Error('Choose an absolute folder location');
      const permission = service.permission(path.dirname(root), path.basename(root), { create: true, tree: true });
      if (!permission.allowed || permission.shared) throw new Error(permission.reason || 'Choose a location outside existing shared vaults');
      try { await fs.mkdir(root); }
      catch (error) { if (error.code === 'EEXIST') throw new Error('That folder already exists. Choose a new folder to join into.'); throw error; }
      created = root;
      recheck();
      await service.join({ invite, root, alias: name });
      recheck();
      return await open(root, recheck);
    } catch (error) {
      // Joining may already have registered this folder or received notes. Preserve it.
      if (created) throw new Error(`${error.message}. The new folder remains at ${created}.`);
      throw error;
    } finally { joining = false; }
  });
}

module.exports = { registerSharedVaultJoin };
