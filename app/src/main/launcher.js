'use strict';
/**
 * The launch window: a small black window that opens before any vault does.
 *
 * Its own window rather than an overlay on the main one, so the main window is only ever
 * created with a vault already open. It chooses a vault and hands off: the main process
 * opens the folder and builds the main window, and this one closes once that window has
 * painted — so there is never a moment with nothing on screen.
 *
 * What the page can ask for is narrow. `launcher:open` takes a path, but only one this
 * process offered it: a recent vault, or a folder the person chose in a native dialog here.
 * `launcher:build` makes a new folder, but only inside Documents or a location chosen the
 * same way. Anything else is refused, and none of these handlers answer any other window.
 *
 * Auto happens inside this window, not a second one: the assistant's settings and keys are
 * saved from here, and Build makes the folder and has the assistant fill it while this window
 * shows the progress. The vault window opens only once the files are written.
 */

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { listVaults, shortPath, forgetVault } = require('./recentVaults');
const { assistantSettings } = require('./securityPolicy');

const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

/** A folder name a person would type: no separators, not hidden, not `.` or `..`. */
function checkName(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean || clean.length > 120 || /[/:\\\0]/.test(clean) || clean.startsWith('.')) {
    throw new Error('Give the vault a name without slashes or colons, not starting with a dot.');
  }
  return clean;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * @param {object} ctx
 * @param {(root: string, opts: {built?: object}) => Promise<BrowserWindow>} ctx.enterVault
 *   opens the vault and returns the main window, not yet shown
 * @param {(root: string, purpose: string, report: Function) => Promise<object>} ctx.buildInto
 *   runs Auto's build in `root` with no window open (vaultBuilder.js)
 * @param {(root: string) => Promise<void>} ctx.abandonBuild undoes a build that made nothing
 * @param {{settings: Function, credentials: Function}} ctx.assistant the Settings window's
 *   own operations, so the launcher saves exactly what it would
 * @param {Promise<object>} [ctx.keys] the key service (keysIpc.startKeys); enables converting a plain folder on Open
 * @param {(dir: string) => Promise<boolean>} ctx.sealNew makes a new empty folder an encrypted vault when the keys are ready (keysIpc.sealNewVault)
 * @param {string|null} ctx.shot `--shot` for the launcher: capture and quit
 * @param {number[]} ctx.frames when to capture, in ms after the window shows
 */
function registerLauncher({ getWindow = () => null, loadState, saveState, enterVault, buildInto, abandonBuild, assistant, collab, networks = null, keys = null, sealNew = async () => false, shot = null, frames = [1400] }) {
  let launcher = null;
  const offered = new Set();
  /** Folders Settings asked to encrypt: offered the prompt even though they have been opened before. */
  const forced = new Set();
  /** Where Build may create a vault: Documents, and any folder chosen in the dialog here. */
  const places = new Set();
  let building = false;
  let forgetting = Promise.resolve();

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!launcher || launcher.isDestroyed() || event.sender !== launcher.webContents) {
        throw new Error('Only the launch window can ask for this');
      }
      return fn(...args);
    });
  }

  handle('launcher:list', async () => {
    const state = await loadState();
    const sharedRoots = new Set(networks ? (await networks.networks.entries()).map(([, v]) => v.root) : []);
    const vaults = (await listVaults(state, os.homedir())).filter(v => !sharedRoots.has(v.root));
    for (const vault of vaults) if (vault.exists) offered.add(vault.root);
    const documents = app.getPath('documents');
    places.add(documents);
    // Whether a provider was set up in an earlier session, so Auto can go straight to the
    // prompt. The model and the endpoint's host only: nothing about keys crosses here.
    const stored = state.prefs?.assistant;
    const saved = stored?.provider === 'summit' ? assistantSettings(stored, { stored: true }) : stored;
    // `apple`: Apple Intelligence is on for Auto; the page asks whether it is ready (it takes an engine).
    const assistantSummary = saved?.model ? { model: saved.model, host: hostOf(saved.base_url), apple: saved.apple_build === true } : null;
    return { vaults, platform: process.platform, assistant: assistantSummary,
      place: { path: documents, where: shortPath(documents, os.homedir()) } };
  });

  handle('launcher:forget', (root) => {
    const task = forgetting.then(() => forgetVault({ loadState, saveState }, root));
    forgetting = task.catch(() => {});
    return task.then(result => { offered.delete(root); return result; });
  });

  // Shared vaults: Join, invite links, and sharing a vault just made (launcherCollab.js).
  const shareNew = require('./launcherCollab').registerLauncherCollab({
    handle, collab, offered, networks, handOff: (root) => handOff(root), show: () => show(), getLauncher: () => launcher,
  });

  // Opening a plain folder doubles as converting it to an encrypted vault (launcherConvert.js).
  if (keys) require('./launcherConvert').registerLauncherConvert({ handle, pending: keys, collab, offered, getLauncher: () => launcher, loadState, saveState, forced });

  if (networks) require('./networks/launcher').registerNetworkLauncher({ handle, networks: networks.networks, open: networks.open, leave: networks.leave, dialog, getLauncher: () => launcher });
  handle('launcher:settings', (value) => assistant.settings(value, launcher));
  handle('launcher:providerModels', () => assistant.providerModels());
  handle('launcher:credentials', (op, args) => assistant.credentials(op, args));
  handle('launcher:verifier', (op) => assistant.verifier(op));
  handle('launcher:apple', () => assistant.apple());

  handle('launcher:place', async () => {
    const result = await dialog.showOpenDialog(launcher, {
      title: 'Where should the vault go?', buttonLabel: 'Choose', properties: ['openDirectory', 'createDirectory'],
      defaultPath: app.getPath('documents'),   // Electron 43+ would otherwise start in Downloads
    });
    if (result.canceled || !result.filePaths[0]) return null;
    places.add(result.filePaths[0]);
    return { path: result.filePaths[0], where: shortPath(result.filePaths[0], os.homedir()) };
  });

  /** Stop a build in progress. The engine drops its drafts, so nothing is written. */
  handle('launcher:stop', () => assistant.request('cancel').catch(() => ({})));

  /** Auto's last step: make the folder, have the assistant fill it, and only then open it. */
  handle('launcher:build', async (name, place, purpose, shared = null) => {
    if (building) return { ok: false, error: 'A build is already running.' };
    building = true;
    let root;
    try {
      if (typeof place !== 'string' || !places.has(place)) throw new Error('Choose where the vault goes.');
      if (typeof purpose !== 'string' || !purpose.trim() || purpose.length > 4000) {
        throw new Error('Say what the vault is for, in a few sentences at most.');
      }
      root = path.join(place, checkName(name));
      await fs.mkdir(root);
    } catch (err) {
      building = false;
      if (err.code === 'EEXIST') return { ok: false, error: `${path.basename(root)} already exists there. Pick another name.` };
      return { ok: false, error: err.message };
    }
    const page = launcher;
    const report = (update) => { if (!page.isDestroyed()) page.webContents.send('launcher:progress', update); };
    const result = await buildInto(root, purpose.trim(), report)
      .catch((err) => ({ status: 'failed', created: [], error: err.message }))
      .finally(() => { building = false; });
    if (!result.created.length) {
      await abandonBuild(root);
      const why = result.status === 'cancelled' ? 'Stopped before any file was written.'
        : result.error || 'The assistant finished without creating any files. Try naming the folders and files you want.';
      return { ok: false, error: why, removed: true };
    }
    if (result.status === 'reset') return { ok: false, error: 'The build session changed. Any files already created remain in the chosen folder.' };
    // Closed mid-build: the files stay where they are, and nothing opens uninvited.
    if (page.isDestroyed()) return { ok: false, error: 'The launch window closed.' };
    if (shared) {
      report({ type: 'phase', text: 'Sharing the vault' });
      try { await shareNew(root, shared.alias); } catch (err) { return { ok: false, error: `Built, but not shared: ${err.message}` }; }
    }
    offered.add(root);
    report({ type: 'phase', text: 'Opening the vault' });
    return handOff(root, { built: { name: path.basename(root), created: result.created, first: result.first, status: result.status } });
  });

  handle('launcher:pick', async () => {
    const result = await dialog.showOpenDialog(launcher, {
      title: 'Open a vault', buttonLabel: 'Open', properties: ['openDirectory', 'createDirectory'],
      defaultPath: app.getPath('documents'),
    });
    if (result.canceled || !result.filePaths[0]) return null;
    offered.add(result.filePaths[0]);
    return { root: result.filePaths[0] };
  });

  handle('launcher:create', async (mode = 'solo', alias = '') => {
    if (mode === 'shared' && !String(alias).trim()) return { error: 'Choose a name others will see.' };
    const result = await dialog.showSaveDialog(launcher, {
      title: 'Create a vault', buttonLabel: 'Create', nameFieldLabel: 'Vault name',
      defaultPath: path.join(app.getPath('documents'), 'New Vault'),
      properties: ['createDirectory'],
    });
    if (result.canceled || !result.filePath) return null;
    try {
      await fs.mkdir(result.filePath);
    } catch (err) {
      // Never adopt an existing folder here: "Create" that quietly opens something else
      // is how a person ends up writing notes into their Downloads folder.
      if (err.code === 'EEXIST') return { error: `${path.basename(result.filePath)} already exists. Use Open for an existing folder.` };
      return { error: `Could not create the folder: ${err.message}` };
    }
    if (mode === 'shared') {
      try { await shareNew(result.filePath, alias); } catch (err) {
        await fs.rm(result.filePath, { recursive: true, force: true }).catch(() => {});
        return { error: `Could not share it: ${err.message}` };
      }
    }
    // Shared vaults stay plain on disk until their sealed serving lands (plan 06 stage 6).
    if (mode !== 'shared') {
      try { await sealNew(result.filePath); } catch (err) { return { error: `Could not encrypt it: ${err.message}` }; }
    }
    offered.add(result.filePath);
    return { root: result.filePath };
  });

  handle('launcher:open', async (root) => {
    if (building) return { ok: false, error: 'Stop the build before opening another vault.' };
    if (typeof root !== 'string' || !offered.has(root)) return { ok: false, error: 'That folder was not offered here.' };
    return handOff(root);
  });

  async function handOff(root, opts = {}) {
    const leaving = launcher;
    let main;
    try {
      main = await enterVault(root, opts);
    } catch (err) {
      return { ok: false, error: `Could not open ${path.basename(root)}: ${err.message}` };
    }
    // Close only once the vault window has painted, so there is no gap between the two.
    const close = () => { if (!leaving.isDestroyed()) leaving.close(); };
    if (main.isVisible()) close();
    else main.once('show', () => setTimeout(close, 60));
    return { ok: true };
  }

  async function capture(win) {
    const shown = Date.now();
    for (const at of frames) {
      await wait(at - (Date.now() - shown));
      const image = await win.webContents.capturePage();
      const file = frames.length > 1 ? shot.replace(/(\.png)?$/, `-${at}.png`) : shot;
      await fs.writeFile(file, image.toPNG());
      console.log(`captured ${file}`);
    }
    app.exit(0);
  }

  function show() {
    if (launcher && !launcher.isDestroyed()) {
      if (launcher.isMinimized()) launcher.restore();
      launcher.show(); launcher.focus(); return launcher;
    }
    const win = new BrowserWindow({
      width: 560,
      height: 700,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Integra',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 18 } } : {}),
      ...(process.platform === 'darwin' ? {} : { autoHideMenuBar: true }),
      // Black from the very first frame: the page fades in on top of this, not of grey.
      backgroundColor: '#000000',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'launcherPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    launcher = win;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    });
    win.webContents.on('console-message', ({ level, message }) => {
      if (level === 'warning' || level === 'error') console.log(`[launcher:${level}] ${message}`);
    });
    if (process.platform === 'linux') win.webContents.once('did-finish-load', () => win.show()); // Wayland needs a visible surface for first paint.
    win.loadFile(path.join(__dirname, '..', 'renderer', 'launch.html'));
    win.once('ready-to-show', () => {
      win.show();
      if (shot) capture(win);
    });
    win.on('closed', () => {
      if (launcher === win) { launcher = null; offered.clear(); places.clear(); }
      if (building) assistant.request('cancel').catch(() => {});
    });
    return win;
  }

  /** Settings → Vaults → Encrypt a folder: show the launch window on that folder's encrypt prompt. */
  function encryptFolder(root) {
    forced.add(root); offered.add(root);
    const win = show();
    const send = () => { if (!win.isDestroyed()) win.webContents.send('launcher:encryptFolder', root); };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(send, 300)); else send();
  }

  // From the vault window's Settings: choose a folder, then show it on the launch window's encrypt prompt.
  ipcMain.handle('vault:encryptFolder', async (event) => {
    const main = getWindow();
    if (!main || main.isDestroyed() || event.sender !== main.webContents) throw new Error('Only the vault window can ask for this');
    const result = await dialog.showOpenDialog(main, { title: 'Choose a folder to encrypt', buttonLabel: 'Choose', properties: ['openDirectory'], defaultPath: app.getPath('documents') });
    if (result.canceled || !result.filePaths[0]) return null;
    encryptFolder(result.filePaths[0]);
    return result.filePaths[0];
  });

  return { show, encryptFolder };
}

module.exports = { registerLauncher };
