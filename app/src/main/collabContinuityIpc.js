'use strict';
// Sender validation is installed globally before these handlers. Vault IDs are validated by serviceRecovery.
function registerContinuityIpc({ ipcMain, service, ready, dialog, getWindow }) {
  ipcMain.handle('collab:recoveryExport', async (_event, id) => {
    await ready;
    const state = await service.recoveryState(id);
    if (!state.canChoose) throw new Error('Only the creator can export recovery copies');
    const result = await dialog.showSaveDialog(getWindow(), { title: 'Export private recovery copies', defaultPath: 'Integra recovery.zip', buttonLabel: 'Export copies' });
    if (result.canceled || !result.filePath) return null;
    const path = require('node:path'), fs = require('node:fs/promises');
    const permission = service.permission(path.dirname(result.filePath), path.basename(result.filePath), { create: true });
    if (!permission.allowed || permission.shared) throw new Error('Choose a location outside shared vaults');
    const bytes = await service.recoveryArchive(id);
    const final = service.permission(path.dirname(result.filePath), path.basename(result.filePath), { create: true });
    if (!final.allowed || final.shared) throw new Error('Export destination changed');
    const handle = await fs.open(result.filePath, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    return { saved: true };
  });
  ipcMain.handle('collab:recoveryInspect', async (_event, id, policy) => { await ready; return service.recoveryInspect(id, policy); });
  ipcMain.handle('collab:recoveryState', async (_event, id) => {
    await ready; return service.recoveryState(id);
  });
  ipcMain.handle('collab:recoveryCapture', async (_event, id) => {
    await ready; return service.recoveryCapture(id);
  });
  ipcMain.handle('collab:recoveryChoose', async (_event, id, request) => {
    await ready; return service.recoveryChoose(id, request);
  });
}
module.exports = { registerContinuityIpc };
