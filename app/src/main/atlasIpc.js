'use strict';
/*
 * The window's calls for atlases (plan 02 §5.3), behind ipcSecurity like every other channel. Atlas files go
 * through AtlasStore (the vault seam); the offline base map and its label glyphs are app assets served from here,
 * so the page never fetches anything itself (its CSP has `connect-src 'none'`).
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { AtlasStore } = require('./atlas/store');

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'basemap');
const BASEMAP = new Set(['countries', 'lakes', 'rivers', 'places', 'regions']);
const FONT = /^Noto Sans Regular$/;
const RANGE = /^\d{1,5}-\d{1,5}$/;

function registerAtlas({ ipcMain, vault, dialog, app, getWindow, trash, pdfText = null, desktopOpen = true }) {
  const store = new AtlasStore(vault);
  const cache = new Map();
  const open = () => { if (!vault.isOpen) throw new Error('Open a vault first'); };
  ipcMain.handle('atlas:list', async () => (vault.isOpen ? store.list() : []));
  ipcMain.handle('atlas:open', async (_e, rel) => { open(); return store.open(rel); });
  ipcMain.handle('atlas:create', async (_e, { folder = '', title } = {}) => { open(); return store.create(folder, title); });
  ipcMain.handle('atlas:edit', async (_e, { path: rel, layer, put, remove } = {}) => {
    open();
    if ((put && !Array.isArray(put)) || (remove && !Array.isArray(remove)) || (put?.length || 0) + (remove?.length || 0) > 5000) throw new Error('Too many changes at once');
    return store.edit(rel, String(layer), { put: put || [], remove: (remove || []).map(String) });
  });
  ipcMain.handle('atlas:saveManifest', async (_e, { path: rel, view, layers } = {}) => { open(); return store.saveManifest(rel, { view, layers }); });
  ipcMain.handle('atlas:addLayer', async (_e, { path: rel, name } = {}) => { open(); return store.addLayer(rel, name); });
  ipcMain.handle('atlas:basemap', async (_e, name) => {
    if (!BASEMAP.has(name)) throw new Error('Unknown base map layer');
    if (!cache.has(name)) cache.set(name, JSON.parse(await fs.readFile(path.join(ASSETS, `${name}.geojson`), 'utf8')));
    return cache.get(name);
  });
  ipcMain.handle('atlas:glyph', async (_e, stack, range) => {
    if (!FONT.test(String(stack)) || !RANGE.test(String(range))) return new Uint8Array(0);
    try { return new Uint8Array(await fs.readFile(path.join(ASSETS, 'fonts', String(stack), `${range}.pbf`))); } catch { return new Uint8Array(0); }
  });
  const files = dialog ? require('./atlasFilesIpc').registerAtlasFiles({ ipcMain, dialog, app, getWindow, vault, store, trash, desktopOpen }) : null;
  const { hostCalls } = getWindow ? require('./atlasHost').atlasHost({ store, vault, getWindow, ipcMain, pdfText }) : { hostCalls: {} };
  return { store, files, hostCalls };
}

module.exports = { registerAtlas };
