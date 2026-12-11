'use strict';
const { app, ipcMain, dialog } = require('electron');
const WAIT_MS = 15000;
const waiting = new Map();

/** A failed or unknown save retains the window. Discard is a separate user choice. */
function installCloseFlush(win) {
  let done = false, asking = false, quitting = false;
  const onQuit = () => { quitting = true; };
  app.on('before-quit', onQuit);
  win.on('closed', () => app.off('before-quit', onQuit));
  win.on('close', async event => {
    if (done || win.webContents.isDestroyed()) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    try {
      for (;;) {
        const result = await flushed(win, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
        if (win.isDestroyed()) return;
        if (result.ok) break;
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning', message: 'Some changes could not be saved.',
          detail: result.error || 'Saving has not finished. Keep this window open to protect your changes.',
          buttons: ['Keep open', 'Try again', 'Close without saving'], defaultId: 0, cancelId: 0,
        });
        if (response === 2) break;
        if (response !== 1) { quitting = false; return; }
      }
      done = true;
      if (quitting) app.quit(); else win.close();
    } catch (error) { quitting = false; console.error(`[save] Window kept open: ${error.message}`); }
    finally { asking = false; }
  });
}

function flushed(win, id) {
  return new Promise(resolve => {
    const finish = result => { clearTimeout(timer); waiting.delete(id); resolve(result); };
    const timer = setTimeout(() => finish({ ok: false, error: 'Saving is taking longer than expected.' }), WAIT_MS);
    waiting.set(id, result => finish(result?.ok === true ? { ok: true } : { ok: false, error: String(result?.error || 'Saving did not complete.') }));
    try { win.webContents.send('app:flush', id); }
    catch (error) { finish({ ok: false, error: error.message }); }
  });
}

function registerCloseFlush() {
  ipcMain.handle('app:flushed', (_event, id, result) => { waiting.get(String(id))?.(result); return true; });
}
module.exports = { installCloseFlush, registerCloseFlush, flushed };
