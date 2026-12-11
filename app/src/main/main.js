'use strict';
/**
 * App lifecycle, the window, and the IPC surface.
 *
 * The renderer never gets `fs`, `child_process` or `require`. Everything it can do is one
 * of the handlers below, each of which validates its own arguments — because the renderer
 * displays note content and model output, and neither of those is trusted input.
 */
const electron = require('electron');
const { app, BrowserWindow, dialog, nativeTheme, net, powerMonitor, protocol, shell, ipcMain, session } = electron;
// Keep this development checkout's settings and keys separate from installed Integra.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', require('node:path').join(app.getPath('appData'), 'Integra Platform Preview'));
}
const desktopOpen = require('./desktopOpen').installPlatformApp(app); // one instance; Windows' app id
const { installIpcSecurity, installPermissionSecurity } = require('./ipcSecurity');
installIpcSecurity(ipcMain, BrowserWindow);
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');
const { attachContextMenu } = require('./contextMenu');
const { mediaHandler } = require('./mediaProtocol');
const { Vault } = require('./vault');
const { capture, assertCurrent } = require('./vaultBoundary');
const { sendToWindow } = require('./windowEvents');
const { Media } = require('./media');
const { registerPdfExtract } = require('./pdfExtract');
const { VaultIndex } = require('./vaultIndex');
const { registerIpc } = require('./ipc');
const { createAppState } = require('./appState');
const { installCloseFlush, registerCloseFlush, flushed } = require('./closeFlush');
registerCloseFlush();
const { registerLauncher } = require('./launcher');
const { buildVault } = require('./vaultBuilder');
const { scheduleShot } = require('./shotHarness');
const { startKeys, sealNewVault } = require('./keysIpc');
const { registerPackages } = require('./packagesIpc');
const { installAppLock } = require('./appLock');
const { registerNetworks } = require('./networks/window');
const { installPeerServing } = require('./peerServing');
const { assistantMediaDir } = require('./assistantMedia');
const { registerPlugins } = require('./plugins/register');
const { startHidden } = require('./desktopStartup');
const { IntegraKernel, registerKernelBridge } = require('../kernel');
const { desktopSelection } = require('./desktopEditions');
const { registerDesktopModules } = require('./desktopModules');
const bundledEdition = require('../../package.json').integraEdition;
const edition = bundledEdition || app.commandLine.getSwitchValue('edition') || 'full';
const desktopModules = desktopSelection(edition);

/*
 * Attachments are served over their own scheme rather than `file:`.
 *
 * The renderer is untrusted by construction, so it never gets a filesystem path it could
 * point an <img> at. `integra-media://vault/<relative path>` goes through `vault.resolve`,
 * which already refuses anything escaping the vault.
 *
 * Registered before `whenReady` because a scheme only becomes *standard* — able to resolve
 * relative URLs and be named in a CSP — if it is declared at this point.
 */
protocol.registerSchemesAsPrivileged([
  // `stream`, so audio and video can be played while they load and seeked without reading the whole file first.
  { scheme: 'integra-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'integra-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: 'integra-news', privileges: { standard: true, secure: true } },
  { scheme: 'integra-studio', privileges: { standard: true, secure: true } },
]);

/*
 * `--vault <path> [--open <relative note>]` opens a given folder instead of the last one.
 * `--shot <path>` renders the window to a PNG and quits (shotHarness.js).
 */
const argValue = (flag) =>
  process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null;
const VAULT = argValue('--vault');
const OPEN = argValue('--open');
const SHOT = process.argv.includes('--shot')
  ? process.argv[process.argv.indexOf('--shot') + 1] || '/tmp/integra-shot.png'
  : null;

const vault = new Vault();
const keyService = startKeys(app, vault, () => loadState()); // plan 06: keys are held in main, never sent to the window
const media = new Media(vault);
const kernel = new IntegraKernel({ dataDir: path.join(app.getPath('userData'), 'kernel-v2') });
let win = null;
let serving = null;

/*
 * The assistant's PDF reading: main names a file and the page reads it (pdfExtract.js). The index
 * takes it too — a PDF is indexed by its text as well as its name, so a question can find it.
 */
const pdfText = registerPdfExtract({ ipcMain, getWindow: () => win });
const index = new VaultIndex(vault, { extractPdf: pdfText });

/** Small JSON file beside the app's own data — recent vaults, prefs, pins (appState.js). */
let appState = null;
const stateFile = () => (appState ||= createAppState(path.join(app.getPath('userData'), 'state.json')));
const loadState = () => stateFile().load();
const saveState = (next) => stateFile().save(next);

async function rememberVault(root) {
  const state = await loadState();
  state.recentVaults = [root, ...(state.recentVaults || []).filter((p) => p !== root)].slice(0, 8);
  state.lastVault = root;
  await saveState(state);
}

function createWindow() {
  const platformWindowOptions = process.platform === 'darwin'
    ? { trafficLightPosition: { x: 18, y: 13 } }
    : process.platform === 'win32'
      ? { autoHideMenuBar: true } // Alt shows it
      : {};

  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...platformWindowOptions,
    backgroundColor: '#0f0f0f', // matched by the boot script before first paint
    icon: path.join(__dirname, '..', '..', 'assets', 'brand', 'logo.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--integra-modules=' + JSON.stringify(desktopModules)],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Renderer console straight to the terminal.
  win.webContents.on('console-message', ({ level, message, lineNumber, sourceId }) => {
    const where = sourceId ? ` (${sourceId.split('/').pop()}:${lineNumber})` : '';
    console.log(`[renderer:${level}] ${message}${where}`);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) =>
    console.log(`[renderer] failed to load: ${desc} (${code})`),
  );

  if (process.platform === 'linux') win.webContents.once('did-finish-load', () => win.show()); // Wayland needs a visible surface for first paint.
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    scheduleShot(win, { app, shot: SHOT, argValue });
  });

  attachContextMenu(win);
  installCloseFlush(win); // pending saves are written before the window goes

  // Out of the app, only the web and mail: block file:, smb:, and custom schemes from note links.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Nor does the window go anywhere but its own pages.
  const own = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href;
  win.webContents.on('will-navigate', (event, url) => {
    if (url === own) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
  });

  vault.onExternalChange = () => sendToWindow(win, 'vault:changed');
  const createdWindow = win;
  createdWindow.on('closed', () => {
    if (win === createdWindow) { win = null; vault.onExternalChange = null; }
  });
  return createdWindow;
}

/** The launcher's hand-off: the vault is open before its window exists. What an Auto build
    made is read once by the new window, which reports it and opens the index note. */
let intent = null;
async function enterVault(root, { built = null } = {}) {
  kernel.lockOrSwitch('vault-switch');
  const opened = await vault.open(root);
  index.clear();
  index.warm();
  await rememberVault(opened);
  intent = built ? { type: 'built', ...built } : null;
  return win || createWindow();
}

/** Auto: open the new folder with no window, and have the assistant fill it. */
async function buildInto(root, purpose, report) {
  await ipc.assistant.reset();
  await vault.open(root);
  const owner = capture(vault);
  index.clear();
  // Folders a build lays out are made inside the new vault only (vault.resolve refuses anything else).
  const makeFolder = async (rel) => {
    assertCurrent(vault, owner);
    await fs.mkdir(vault.resolve(rel), { recursive: true });
    assertCurrent(vault, owner);
  };
  return buildVault(ipc.assistant, purpose, report, { makeFolder });
}

/** A build that made nothing leaves nothing: no session, no open vault, no empty folder. */
async function abandonBuild(root) {
  await ipc.assistant.reset().catch(() => {});
  await vault.close();
  await fs.rmdir(root).catch(() => { /* not empty: something was written, so it stays */ });
}

// --- lifecycle -------------------------------------------------------------------------

const ipc = registerIpc({
  vault,
  kernel,
  keys: keyService,
  media,
  index,
  pdfText,
  getWindow: () => win,
  loadState,
  saveState,
  rememberVault,
  configureServing: (on) => serving?.configure(on),
  vaultOverride: VAULT,
  openOverride: OPEN,
  takeIntent: () => { const taken = intent; intent = null; return taken; },
  // A goal reminder clicked with no window open: back in through the launcher, as the dock does.
  showApp: () => (win && !win.isDestroyed() ? win.show() : launcher.show()),
});
registerPackages({ ipcMain, dialog, app, getWindow: () => win, vault, keys: keyService, rememberVault }); // plan 06 §5.9

/* `--vault` is for fixtures and screenshots of the main window, so it skips the launcher;
   without it, `--shot` photographs the launcher instead (`--shot-frames 100,400,1400` for
   several moments of its entrance). */
const appLock = installAppLock({
  pending: keyService,
  getWindow: () => win,
  stopEditor: () => ipc.suspendEditor(),
  closeVault: async () => { kernel?.lockOrSwitch('app-lock'); await vault.close(); index.clear(); },
  showLauncher: () => launcher.show(),
  loadState,
  saveState,
  ipcMain,
  powerMonitor,
  flushed,
  dialog,
  collab: ipc.collab,
});

const networks = registerNetworks({
  collab: ipc.collab,
  kernel,
  getMain: () => win,
  getVault: () => vault,
  loadState,
  openWorkspace: async (root, note = null) => {
    await ipc.assistant.reset();
    ipc.collab.forgetEditor();
    const page = await enterVault(root);
    page.webContents.send('networks:workspaceOpened', root, note);
    page.show();
  },
});

const launcher = registerLauncher({
  loadState,
  saveState,
  enterVault,
  buildInto,
  abandonBuild,
  assistant: ipc.assistant,
  collab: ipc.collab,
  networks,
  keys: keyService,
  getWindow: () => win,
  sealNew: sealNewVault(keyService),
  shot: VAULT ? null : SHOT,
  frames: (argValue('--shot-frames') || '1400').split(',').map(Number),
});

app.whenReady().then(async () => {
  serving = await installPeerServing({
    app,
    ...electron,
    collab: ipc.collab,
    loadState,
    saveState,
    show: () => desktopOpen.bringForward(BrowserWindow, () => launcher.show()),
    icon: path.join(__dirname, '../../assets/brand/logo.png'),
  });
  nativeTheme.themeSource = 'dark';
  installPermissionSecurity(session.defaultSession, BrowserWindow);

  // Serve attachments. A request that resolves outside the vault throws in `resolve` and is
  // answered 403 rather than being allowed to read the disk.
  protocol.handle('integra-media', mediaHandler(
    vault,
    (rel, context) => ipc.collab.resolveMediaPath(rel, context),
    { assistantDir: assistantMediaDir(app.getPath('userData')) },
  ));
  registerPlugins({
    ipcMain,
    protocol,
    net,
    app,
    vault,
    getWindow: () => win,
    appRoot: path.join(__dirname, '..', '..'),
  });
  protocol.handle('integra-news', async (request) => {
    const response = await ipc.newsThumbs(request);
    return response.status === 404 ? networks.thumbs(request) : response;
  });
  await kernel.open();
  registerKernelBridge({
    ipcMain,
    protocol,
    kernel,
    desktopModules: registerDesktopModules({ ipcMain, kernel, getVault: () => vault }),
    dialog,
    getWindow: () => win,
    getVault: () => vault,
    emitStudio: (evt) => sendToWindow(win, 'kernel:studio:event', evt),
  });

  // In development the dock reads this; a packaged build takes it from the bundle instead.
  if (process.platform === 'darwin' && app.dock) {
    // The same transparent mark as the packaged icon (make-brand.js), not the black square.
    const icns = path.join(__dirname, '..', '..', 'assets', 'brand', 'icon.iconset', 'icon_1024x1024.png');
    try { app.dock.setIcon(icns); } catch { /* the icon is cosmetic; never fail the launch */ }
  }
  // Every launch starts at the launcher, which opens the vault; the main window is only
  // ever created with one. `--vault` skips it, for fixtures.
  if (VAULT) {
    createWindow();
    if (await vault.open(VAULT).then(() => true, () => false /* the renderer shows the picker */)) index.warm();
  } else if (!startHidden(app, serving)) {
    launcher.show();
  }
  // Dock activation returns through the vault picker.
  desktopOpen.onFocus(() => desktopOpen.bringForward(BrowserWindow, () => (VAULT ? createWindow() : launcher.show())));
  app.on('activate', () => {
    desktopOpen.bringForward(BrowserWindow, () => (VAULT ? createWindow() : launcher.show()));
  });
});

app.on('window-all-closed', () => {
  if (serving?.keepRunning() || appLock.locking()) {
    ipc.suspendEditor();
    return;
  }
  ipc.stop();
  kernel.vaultSync.clear();
  vault.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => { kernel?.close(); ipc.stop(); });
