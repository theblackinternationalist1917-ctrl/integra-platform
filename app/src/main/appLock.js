'use strict';
/*
 * Locking the whole app (plan 06 §5.5): the lock menu key (⌃⌘L), the Lock now button, and auto-lock (never, on
 * sleep, or after 5, 15 or 60 minutes without keyboard or mouse use anywhere on the computer).
 *
 * Locking in order: the main window saves everything it holds (if that fails the lock is refused and the window
 * stays, so no edit is lost), then the window closes, the assistant session stops, the vault closes, and the key
 * service zeroes the keys. The launch window then comes up on the lock screen.
 * The choice is kept in state.json as `autoLock`.
 */
const MODES = { off: 0, sleep: 0, 5: 5, 15: 15, 60: 60 };
const POLL_MS = 15000;

const normalise = (value) => (String(value) in MODES ? String(value) : 'off');

/** Whether `input` is the lock key: ctrl+cmd+L on a Mac, ctrl+alt+L elsewhere (Alt is the Windows/Linux Command). */
function isLockKey(input, platform = process.platform) {
  if (input.type !== 'keyDown' || String(input.key).toLowerCase() !== 'l' || !input.control || input.shift) return false;
  return platform === 'darwin' ? Boolean(input.meta) && !input.alt : Boolean(input.alt) && !input.meta;
}

/** True when the pointer and keyboard have been idle at least `minutes` for a mode that counts minutes. */
function idleLongEnough(mode, idleSeconds) { return MODES[mode] > 0 && idleSeconds >= MODES[mode] * 60; }

function installAppLock({ pending, getWindow, stopEditor, closeVault, showLauncher, loadState, saveState, ipcMain, powerMonitor, flushed, dialog, collab }) {
  let service = null, mode = 'off', timer = null, locking = false;

  async function lock() {
    if (!service || service.status().locked || locking) return;
    locking = true; // the closing window must not read as "all windows closed" and quit the app
    try { await service.lock(); } catch (error) {
      dialog?.showMessageBox(getWindow(), { type: 'warning', message: 'Integra could not lock yet.', detail: error.message, buttons: ['OK'] });
      throw error;
    } finally { locking = false; }
  }

  function watch() {
    clearInterval(timer); timer = null;
    if (MODES[mode] > 0) timer = setInterval(() => { if (idleLongEnough(mode, powerMonitor.getSystemIdleTime())) lock().catch(() => {}); }, POLL_MS);
    if (timer?.unref) timer.unref();
  }

  const onSleep = () => { if (mode === 'sleep' || MODES[mode] > 0) lock().catch(() => {}); };
  powerMonitor?.on?.('suspend', onSleep);
  powerMonitor?.on?.('lock-screen', onSleep);

  (async () => {
    service = await pending.catch(() => null);
    if (!service) return;
    const state = await loadState().catch(() => ({}));
    mode = normalise(state.autoLock); watch();
    service.onBeforeLock(async () => {
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        const id = `lock-${Date.now()}`;
        const result = await flushed(win, id);
        if (!result.ok) throw new Error(result.error || 'Some changes could not be saved.');
        win.destroy();
      }
      await stopEditor();
      await closeVault();
    }, { required: true });
    if (collab) { // shared vaults that seal everything keep relaying while locked, holding no content key (collab/sealedServing.js)
      const follow = (on) => collab.ready.then(() => collab.service.setContentLocked(on)).catch(() => {});
      if (service.status().locked) follow(true);
      service.on('locked', () => follow(true));
      service.on('unlocked', () => follow(false));
    }
    service.on('locked', () => {
      const win = showLauncher(); // an open launch window is still showing its vault list; it reloads onto the lock screen
      if (win && !win.webContents.isLoading()) win.webContents.reload();
    });
  })();

  // A new window is watched for the lock key; the lock screen itself has nothing to lock.
  const hook = (win) => win.webContents.on('before-input-event', (event, input) => {
    if (isLockKey(input)) { event.preventDefault(); lock().catch(() => {}); }
  });
  require('electron').app.on('browser-window-created', (_e, win) => hook(win));

  // The window's lock call goes through here, so the same flush, refusal and launch-window rules apply.
  ipcMain.removeHandler('keys:lock');
  ipcMain.handle('keys:lock', async () => { await lock(); return service ? service.status() : {}; });
  ipcMain.handle('keys:autoLock', async (_e, value) => {
    if (value !== undefined && value !== null && typeof value !== 'object') {
      mode = normalise(value);
      const state = await loadState();
      state.autoLock = mode;
      await saveState(state);
      watch();
    }
    return { mode };
  });
  return { lock, locking: () => locking };
}

module.exports = { installAppLock, isLockKey, idleLongEnough, normalise };
