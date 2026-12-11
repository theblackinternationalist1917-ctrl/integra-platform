'use strict';
/**
 * Settings → Updates (updates.js and appUpdates.js) and the private release token store.
 */
const path = require('node:path');
const { Updates } = require('./updates');
const { AppUpdates } = require('./appUpdates');
const { createCredentialStore } = require('./localCredentials');
const { osCredentialProtection } = require('./credentialProtection');
const { sendToWindow } = require('./windowEvents');

const RELEASE_TOKEN = 'INTEGRA_RELEASE_TOKEN';

function registerUpdatesIpc({ app, dialog, ipcMain, shell, getWindow, engine }) {
  const updates = new Updates({ app, resources: process.resourcesPath, root: app.getAppPath() });
  ipcMain.handle('updates:status', () => updates.status());
  ipcMain.handle('updates:check', () => updates.check());

  const updateAction = (message, action) => async () => {
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning',
      buttons: ['Cancel', 'Continue'],
      defaultId: 0,
      cancelId: 0,
      message,
    });
    if (response !== 1) throw new Error('Update cancelled');
    return action();
  };

  ipcMain.handle('updates:upgrade', updateAction(
    'Build an updated Integra application from the local source?',
    () => updates.upgrade((progress) => sendToWindow(getWindow(), 'updates:progress', progress)),
  ));
  ipcMain.handle('updates:restart', updateAction(
    'Install the staged Integra application and restart?',
    () => updates.restart(),
  ));
  ipcMain.handle('updates:restore', updateAction(
    'Restore the previous Integra application and restart?',
    () => updates.restore(),
  ));

  // New versions of Integra itself, from its releases (appUpdates.js); installed only between assistant turns.
  // The release repository is private, so a check reads it with a token in its own private store.
  const releaseTokens = createCredentialStore(
    path.join(app.getPath('userData'), 'updates.noindex', 'release-token.json'),
    osCredentialProtection(),
  );
  const appUpdates = new AppUpdates({
    app,
    updates,
    busy: () => engine.busy,
    explain: engine.explainRelease,
    modelsDir: path.join(app.getPath('userData'), 'models'),
    token: () => releaseTokens.value(RELEASE_TOKEN),
    onChange: (value) => sendToWindow(getWindow(), 'updates:app', value),
  });
  appUpdates.start();

  ipcMain.handle('updates:appStatus', () => appUpdates.status());
  ipcMain.handle('updates:appCheck', () => appUpdates.check());
  ipcMain.handle('updates:appDownload', () => appUpdates.download());
  ipcMain.handle('updates:appAutomatic', (_e, on) => appUpdates.setAutomatic(on === true));
  ipcMain.handle('updates:appInstall', updateAction(
    'Install the new version of Integra? It restarts once no assistant task is running.',
    () => { appUpdates.install(); },
  ));
  ipcMain.handle('updates:appPage', () => {
    const page = appUpdates.status().page;
    if (page) shell.openExternal(page);
  });

  // The release token: presence comes back, the value never does. Saving it makes the next check work.
  ipcMain.handle('updates:releaseToken', async (_e, op, value) => {
    if (op === 'status') return { saved: Boolean(await releaseTokens.value(RELEASE_TOKEN)) };
    if (op === 'save') { await releaseTokens.set(RELEASE_TOKEN, value, 'https://api.github.com'); return { saved: true }; }
    if (op === 'forget') { await releaseTokens.delete(RELEASE_TOKEN); return { saved: false }; }
    throw new Error('Unknown release token operation');
  });

  return { quitting: () => appUpdates.quitting() };
}

module.exports = { registerUpdatesIpc };
