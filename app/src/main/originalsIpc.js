'use strict';
/*
 * The banner in the vault window about plain originals left beside an encrypted vault after conversion
 * (plan 06 §5.6, sealed/convert.js). `vault:originals` says whether the question is still open for the
 * open vault; `vault:originalsDecide` asks it (Move to Trash, Keep beside the vault) and applies the answer.
 * Nothing is removed unless the person chooses Move to Trash, and Keep is remembered so the banner goes.
 */
const path = require('node:path');

function registerOriginals({ ipcMain, vault, loadState, saveState, dialog, getWindow, trash }) {
  const convert = require('./sealed/convert');
  const open = () => (vault.isOpen ? vault.root : null);
  const pending = async (root) => {
    if (!root) return false;
    const state = await loadState();
    return !(state.keptOriginals || []).includes(root) && Boolean(await convert.originalsBeside(root));
  };

  ipcMain.handle('vault:originals', async () => ({ beside: await pending(open()).catch(() => false) }));

  ipcMain.handle('vault:originalsDecide', async () => {
    const root = open();
    if (!root || !(await pending(root))) return { beside: false };
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'question', message: `Unencrypted originals of ${path.basename(root)}`,
      detail: 'A plain copy of every file is still beside the vault.',
      buttons: ['Move to Trash', 'Keep beside the vault', 'Not now'], defaultId: 2, cancelId: 2,
    });
    if (response === 2) return { beside: true };
    const choice = response === 0 ? 'trash' : 'keep';
    await convert.settleOriginals(root, choice, trash);
    if (choice === 'keep') {
      const state = await loadState();
      await saveState({ ...state, keptOriginals: [...new Set([...(state.keptOriginals || []), root])] });
    }
    return { beside: false };
  });
}

module.exports = { registerOriginals };
