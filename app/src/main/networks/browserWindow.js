'use strict';
const { BrowserWindow } = require('electron');
const path = require('node:path');
const { installCloseFlush } = require('../closeFlush');
function networkWindow() {
  let window = null;
  return {
    get: () => window && !window.isDestroyed() ? window : null,
    show(id = null, tool = null) {
      if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); if (id) { const send = () => window?.webContents.send('networks:select', id, tool); if (window.webContents.isLoading()) window.webContents.once('did-finish-load', send); else send(); } return window; }
      window = new BrowserWindow({ width: 1320, height: 880, minWidth: 920, minHeight: 620,
        title: 'Networks · Integra', backgroundColor: '#0b0b0c', show: false,
        ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 18 } } : { autoHideMenuBar: true }),
        webPreferences: { preload: path.join(__dirname, '../networksPreload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
      const opened = window;
      installCloseFlush(opened);
      opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      opened.webContents.on('will-navigate', event => event.preventDefault());
      opened.webContents.on('console-message', ({ level, message }) => { if (['warning', 'error'].includes(level)) console.log(`[networks:${level}] ${message}`); });
      opened.loadFile(path.join(__dirname, '../../renderer/networks.html'));
      opened.once('ready-to-show', () => opened.show());
      if (id) opened.webContents.once('did-finish-load', () => opened.webContents.send('networks:select', id, tool));
      opened.on('closed', () => { if (window === opened) window = null; });
      return opened;
    },
  };
}
module.exports = { networkWindow };
