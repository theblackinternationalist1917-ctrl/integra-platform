'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Worker } = require('node:worker_threads');
const { BrowserWindow, desktopCapturer, session } = require('electron');
const { callScope } = require('./calls/scope');
const keys = require('./collab/keys');
const { delegation, MAX_MEDIA } = require('./calls/crypto');
const { sendToWindow } = require('./windowEvents');

function registerCalls({ ipcMain, current, service }) {
  let win = null, worker = null, active = null, status = null, monitor = null, pending = new Map(), next = 0;
  let deviceConsent = false, sources = new Map(), selectedSource = null, opening = false, joinVersion = 0, selected = null;
  const page = pathToFileURL(path.join(__dirname, '../renderer/call.html')).href;
  const revocations = shared => JSON.stringify([[...shared.roster.removed].sort(), [...shared.roster.tickets].sort()]);
  const check = event => { if (!win || event.sender !== win.webContents) throw new Error('Not the call window'); };
  function stop() {
    joinVersion++; clearInterval(monitor); monitor = null; deviceConsent = false; active = null;
    for (const { resolve, timer } of pending.values()) { clearTimeout(timer); resolve(false); } pending.clear();
    if (worker) { const old = worker; worker = null; old.postMessage({ type: 'close' }); setTimeout(() => old.terminate(), 1500).unref?.(); }
    status = null; sources.clear(); selectedSource = null;
  }
  ipcMain.handle('calls:open', async (_event, options = {}) => {
    if (opening) return;
    opening = true;
    try {
      const cur = await current();
      if (!cur || cur.shared.disabled) throw new Error('Open a connected shared vault first');
      const channel = options.channel ?? '';
      if (options.vault && options.vault !== cur.id) throw new Error('Open this group’s vault first');
      const scope = callScope(cur.shared, channel);
      if (win && !win.isDestroyed()) {
        if (selected?.vault === cur.id && selected.channel === channel) { win.show(); win.focus(); return; }
        if (worker) { win.show(); win.focus(); throw new Error('Leave your current call before starting one in another group'); }
        stop(); win.destroy();
      }
      selected = { vault: cur.id, channel, name: scope.name, palette: options.palette === 'dark' ? 'dark' : 'press' };
      const ses = session.fromPartition('integra-experimental-calls');
      const valid = (contents, details) => contents === win?.webContents && contents.getURL() === page && details?.isMainFrame === true;
      ses.setPermissionCheckHandler((contents, permission, _origin, details) => valid(contents, details) && deviceConsent && permission === 'media');
      ses.setPermissionRequestHandler((contents, permission, callback, details) => callback(valid(contents, details) && deviceConsent && permission === 'media'));
      ses.setDisplayMediaRequestHandler((request, callback) => {
        const source = sources.get(selectedSource); selectedSource = null; sources.clear();
        if (!deviceConsent || request.frame !== win?.webContents.mainFrame || request.frame.url !== page || !source) return callback({});
        callback({ video: source });
      });
      win = new BrowserWindow({ width: 1000, height: 760, minWidth: 700, title: 'Integra — Group call',
        backgroundColor: '#0b0b0c', webPreferences: { session: ses, preload: path.join(__dirname, 'callPreload.js'),
          sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', event => event.preventDefault());
      win.webContents.on('render-process-gone', stop);
      win.on('closed', () => { stop(); win = null; });
      await win.loadFile(path.join(__dirname, '../renderer/call.html'));
    } finally { opening = false; }
  });
  ipcMain.handle('calls:context', event => { check(event); return { name: selected.name, palette: selected.palette }; });
  ipcMain.handle('calls:join', async (event, limitMbps) => {
    check(event);
    if (worker) return status;
    if (!Number.isFinite(limitMbps) || limitMbps < 0.5 || limitMbps > 100) throw new Error('Choose an upload limit between 0.5 and 100 Mbps');
    const version = ++joinVersion;
    const cur = await current();
    check(event);
    if (version !== joinVersion) throw new Error('Call join cancelled');
    if (worker) return status;
    if (!cur || cur.shared.disabled || cur.id !== selected?.vault) throw new Error('This shared vault is no longer available');
    const shared = cur.shared, pair = keys.newSigningPair(), detail = await service.status(cur.id);
    const scope = callScope(shared, selected.channel), secret = scope.secret;
    const config = { vault: shared.id, epoch: shared.epoch, admin: shared.adminPublicKey, authority: shared.adminPublicKey.authority && { keys: shared.adminPublicKey.authority.keys.map(k => k.toString('hex')), heads: shared.adminPublicKey.authority.heads }, grantSet: shared.grantSet, vouchers: shared.roster.list().map(m => m.device), secret,
      removed: [...shared.roster.removed], tickets: [...shared.roster.tickets], pair,
      cert: delegation(shared, pair), topic: keys.derive(secret, 'integra/call/discovery/v1'),
      alias: detail.alias || 'Participant', network: service.network, limit: limitMbps * 125000 };
    check(event);
    if (version !== joinVersion || shared.disabled || service.live(shared.id) !== shared) throw new Error('Call join cancelled');
    active = { shared, epoch: shared.epoch, id: shared.id, revocations: revocations(shared), scope: scope.stamp }; deviceConsent = true;
    worker = new Worker(path.join(__dirname, 'calls/worker.js'), { workerData: config });
    const owned = worker;
    worker.on('message', message => {
      if (worker !== owned) return;
      if (message.type === 'published') {
        const p = pending.get(message.request); if (p) { clearTimeout(p.timer); p.resolve(true); pending.delete(message.request); }
      } else if (message.type === 'status') { status = message.status; sendToWindow(win, 'calls:status', status); }
      else if (message.type === 'media') {
        if (!sendToWindow(win, 'calls:media', message)) owned.postMessage({ type: 'consumed' });
      } else if (message.type === 'problem') sendToWindow(win, 'calls:problem', message.message);
    });
    worker.on('error', error => { if (worker === owned) { sendToWindow(win, 'calls:problem', error.message); stop(); } });
    worker.on('exit', () => { if (worker === owned) { sendToWindow(win, 'calls:problem', 'The call connection stopped. Leave and rejoin.'); stop(); } });
    monitor = setInterval(() => {
      let scopeChanged = false;
      try { scopeChanged = callScope(shared, selected.channel).stamp !== active?.scope; } catch { scopeChanged = true; }
      if (scopeChanged || !active || service.live(active.id) !== shared || shared.disabled || shared.epoch !== active.epoch || revocations(shared) !== active.revocations) {
        sendToWindow(win, 'calls:problem', 'Vault membership changed. Leave and rejoin the call.'); stop();
      }
    }, 500);
    return { joining: true };
  });
  ipcMain.handle('calls:publish', (event, kind, bytes) => {
    check(event);
    if (!['audio', 'camera', 'screen'].includes(kind) || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_MEDIA) throw new Error('Invalid call media');
    if (!worker || pending.size >= 4) return false;
    return new Promise(resolve => {
      const request = ++next, timer = setTimeout(() => { pending.delete(request); resolve(false); }, 500);
      pending.set(request, { resolve, timer }); worker.postMessage({ type: 'publish', request, kind, data: bytes });
    });
  });
  ipcMain.handle('calls:consumed', event => { check(event); worker?.postMessage({ type: 'consumed' }); });
  ipcMain.handle('calls:watch', (event, ids, screen = '') => {
    check(event);
    if (!Array.isArray(ids) || ids.length > 6 || !ids.every(id => /^[0-9a-f]{64}$/.test(id))) throw new Error('Invalid camera selection');
    if (screen && (typeof screen !== 'string' || !/^[0-9a-f]{64}$/.test(screen))) throw new Error('Invalid screen selection');
    worker?.postMessage({ type: 'watch', ids, screen });
  });
  ipcMain.handle('calls:screen', (event, active) => { check(event); worker?.postMessage({ type: 'screen', active: active === true }); });
  ipcMain.handle('calls:sources', async event => {
    check(event); if (!deviceConsent) return [];
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
    check(event); sources = new Map(list.map(source => [source.id, source]));
    return list.map(({ id, name }) => ({ id, name }));
  });
  ipcMain.handle('calls:selectSource', (event, id) => { check(event); if (!sources.has(id)) throw new Error('Choose a screen or window'); selectedSource = id; });
  ipcMain.handle('calls:leave', event => { check(event); stop(); });
  return { stop };
}
module.exports = { registerCalls };
