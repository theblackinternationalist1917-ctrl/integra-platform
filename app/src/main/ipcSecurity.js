'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = pathToFileURL(path.join(__dirname, '..', 'renderer') + path.sep).href;
const READ_ONLY = new Set(['vault:read', 'vault:tree']);
function allowed(channel, page) {
  if (page === ROOT + 'networks.html') return channel === 'app:flushed' || (channel.startsWith('networks:') && channel !== 'networks:publishFromVault');
  if (channel === 'networks:open') return page === ROOT + 'index.html' || page === ROOT + 'launch.html';
  if (channel.startsWith('calls:')) return page === ROOT + (channel === 'calls:open' ? 'index.html' : 'call.html');
  if (page === ROOT + 'index.html') return !channel.startsWith('launcher:');
  if (page === ROOT + 'launch.html') return channel.startsWith('launcher:') || channel.startsWith('models:') || ['subscriptions:action','subscriptions:claude'].includes(channel);
  return page === ROOT + 'print.html' && READ_ONLY.has(channel);
}

/** Install once, before any handler registration, so new handlers cannot omit validation. */
function installIpcSecurity(ipcMain, BrowserWindow) {
  const register = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => register(channel, (event, ...args) => {
    const sender = event?.sender, frame = event?.senderFrame;
    const window = sender && BrowserWindow.fromWebContents(sender);
    if (!window || window.isDestroyed() || sender.isDestroyed() || !frame || frame !== sender.mainFrame ||
        frame.url !== sender.getURL() || !allowed(channel, frame.url)) {
      throw new Error('Unauthorized IPC sender');
    }
    return handler(event, ...args);
  });
}
/** Copy link/path uses sanitized clipboard writes. All read/device/network permissions stay denied. */
function installPermissionSecurity(session, BrowserWindow, {mainPage=ROOT+'index.html'}={}) {
  const allowedWrite = (contents, permission, details) => {
    if (!['clipboard-sanitized-write','media'].includes(permission) || !contents || contents.isDestroyed()) return false;
    const window = BrowserWindow.fromWebContents(contents);
    return Boolean(window && !window.isDestroyed() && details?.isMainFrame === true &&
      contents.getURL() === mainPage && (details.requestingUrl === contents.getURL() || (permission==='media' && !details.requestingUrl)) && (permission==='clipboard-sanitized-write' || require('./microphone').allowed(contents,details)));
  };
  session.setPermissionCheckHandler((contents, permission, _origin, details) => allowedWrite(contents, permission, details));
  session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowedWrite(contents, permission, details)));
}
module.exports = { installIpcSecurity, installPermissionSecurity, allowed };
