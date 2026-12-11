'use strict';
/**
 * The bridge for the hidden window a note is printed from (pdfExport.js): only what the
 * reading-view renderers need to draw a note, which is to read notes and list the vault for
 * embeds. It cannot write, rename, move or delete anything, and cannot reach the assistant.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('integra', {
  vault: {
    tree: () => ipcRenderer.invoke('vault:tree'),
    read: (path) => ipcRenderer.invoke('vault:read', path),
  },
});
