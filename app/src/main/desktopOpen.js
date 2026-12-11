'use strict';
/**
 * Windows and Linux desktop requests arrive through argv — the first launch's, and each later
 * launch's through `second-instance` — while macOS keeps its native open-file/open-url events.
 * One instance runs: a second launch hands its arguments over and exits. The same shape as the
 * Linux port's module, with Windows added.
 */
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const instances = new WeakMap();
const ARGV_PLATFORMS = new Set(['linux', 'win32']);

function requests(argv, cwd) {
  const found = [];
  for (const value of argv) {
    if (typeof value !== 'string' || value.startsWith('-')) continue;
    if (/^integra:\/\/join\//i.test(value) && value.length <= 600) found.push({ kind: 'invite', value });
    else {
      let file = value;
      try { if (file.startsWith('file:')) file = fileURLToPath(file); } catch { continue; }
      if (/\.integraplan$/i.test(file)) found.push({ kind: 'plan', value: path.resolve(cwd, file) });
      else if (/\.integravault$/i.test(file)) found.push({ kind: 'package', value: path.resolve(cwd, file) });
      else if (/\.integraatlas$/i.test(file)) found.push({ kind: 'atlas', value: path.resolve(cwd, file) });
    }
  }
  return found;
}

function installDesktopOpen(app, { platform = process.platform, argv = process.argv, cwd = process.cwd() } = {}) {
  if (instances.has(app)) return instances.get(app);
  if (platform === 'linux') app.setDesktopName?.(require('../../package.json').desktopName || 'integra.desktop');
  const pending = [], handlers = new Map(); let ready = false;
  const primary = !ARGV_PLATFORMS.has(platform) || app.requestSingleInstanceLock();
  function drain() {
    if (!ready) return;
    for (let i = 0; i < pending.length;) {
      const handler = handlers.get(pending[i].kind);
      if (handler) { const item = pending.splice(i, 1)[0]; handler(item.value); } else i++;
    }
  }
  function receive(args, where) { pending.push(...requests(args, where)); drain(); }
  const api = { primary,
    onInvite(handler) { handlers.set('invite', handler); drain(); },
    onPlan(handler) { handlers.set('plan', handler); drain(); },
    onPackage(handler) { handlers.set('package', handler); drain(); },
    onAtlas(handler) { handlers.set('atlas', handler); drain(); },
    /** A plain second launch (nothing to open): bring the running app forward. */
    onFocus(handler) { handlers.set('focus', handler); },
  };
  instances.set(app, api);
  if (primary && ARGV_PLATFORMS.has(platform)) {
    // A packaged Windows app's argv[0] is Integra.exe; in development it is electron.exe then the app path.
    receive(argv.slice(app.isPackaged === false ? 2 : 1), cwd);
    app.on('second-instance', (_event, args, where) => {
      const found = requests(args.slice(1), where || cwd);
      if (!found.length) { if (ready) handlers.get('focus')?.(); return; }
      pending.push(...found); drain();
    });
    app.whenReady().then(() => { ready = true; drain(); });
  }
  return api;
}
/** Startup for main.js: a second instance exits at once; Windows gets the app id that the installer's
 *  shortcut and notifications use (package-windows.js' appId). */
function installPlatformApp(app, options) {
  const api = installDesktopOpen(app, options);
  if (!api.primary) app.exit(0);
  if ((options?.platform || process.platform) === 'win32') app.setAppUserModelId('com.integra.gui');
  api.bringForward = (BrowserWindow, otherwise) => {
    const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    const open = BrowserWindow.getFocusedWindow?.() || windows.find(w => w.isVisible()) || windows[0];
    if (!open) return otherwise();
    if (open.isMinimized()) open.restore();
    if (!open.isVisible()) open.show();
    if (!open.isFocused?.()) open.focus();
  };
  return api;
}
module.exports = { installDesktopOpen, installPlatformApp, requests };
