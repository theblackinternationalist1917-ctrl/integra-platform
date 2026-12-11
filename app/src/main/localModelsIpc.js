'use strict';
/*
 * Local models (localModels.js), offered to the Settings window and the launcher: the list, a
 * download with its progress (sent to whichever page asked, as `models:progress`), cancel, remove.
 */
const { ipcMain, dialog, BrowserWindow } = require('electron');

function registerLocalModels(models) {
  const str = (v) => String(v ?? '');
  ipcMain.handle('models:list', () => models.list());
  ipcMain.handle('models:download', (event, id) => models.download(str(id), (update) => {
    if (!event.sender.isDestroyed()) event.sender.send('models:progress', update);
  }));
  ipcMain.handle('models:cancel', (_e, id) => models.cancel(str(id)));
  ipcMain.handle('models:remove', (_e, id) => models.remove(str(id)));
  ipcMain.handle('models:import', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || undefined;
    const picked = await dialog.showOpenDialog(win, {
      title: 'Install local model (.gguf)',
      properties: ['openFile'],
      filters: [{ name: 'GGUF Model', extensions: ['gguf'] }],
    });
    if (picked.canceled || !picked.filePaths?.length) return { cancelled: true };
    return models.importLocal(picked.filePaths[0]);
  });
}

module.exports = { registerLocalModels };
