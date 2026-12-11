'use strict';
/*
 * Atlas files in and out (plan 02 §5.7): import a CSV, Excel, GeoJSON, KML or GPX file as a data layer (with a
 * column mapping the person confirms), annotate imported features, export a layer, and move whole atlases as
 * `.integraatlas` packages. Files are chosen in dialogs shown here; the window only ever holds a token.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const tabular = require('./atlas/tabular');
const geo = require('./atlas/geo');
const { suggest, toFeatures } = require('./atlas/importer');
const { writePackage, readPackage } = require('./packages/container');
const format = require('./atlas/format');

const MAX_FILE = 64 * 1024 * 1024;
const IMPORTABLE = ['csv', 'tsv', 'txt', 'xlsx', 'geojson', 'json', 'kml', 'gpx']; // datapackage.json (Frictionless) is a json
const PACKAGE_FILE = /^(atlas\.md|atlas\.json|annotations\.jsonl|entities\.jsonl|layers\/[0-9a-z-]+\.(geojson|geojsonl|recipe\.json)|notes\/[^/]+\.md|media\/[^/]+\.(png|jpe?g|webp|gif))$/i;
const plainPath = (p) => p.replace(/[/\\:]/g, ' ').trim();

function registerAtlasFiles({ ipcMain, dialog, app, getWindow, vault, store, trash, desktopOpen = true }) {
  const picked = new Map();
  const open = () => { if (!vault.isOpen) throw new Error('Open a vault first'); };

  ipcMain.handle('atlas:pickImport', async () => {
    open();
    const r = await dialog.showOpenDialog(getWindow(), { title: 'Import into the atlas', properties: ['openFile'], filters: [{ name: 'Data and map files', extensions: IMPORTABLE }], defaultPath: app.getPath('documents') });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0], name = path.basename(file), ext = name.split('.').pop().toLowerCase();
    if ((await fs.stat(file)).size > MAX_FILE) throw new Error('That file is over 64 MB');
    const bytes = await fs.readFile(file);
    const token = crypto.randomBytes(16).toString('hex');
    if (/^datapackage\.json$/i.test(name)) {
      const tables = await require('./atlas/frictionless').readPackageTables(JSON.parse(bytes.toString('utf8')), path.dirname(file));
      picked.set(token, { kind: 'table', name, tables });
      return { token, name, kind: 'table', sheets: tables.map((t) => ({ name: t.name, headers: t.headers, count: t.records.length, sample: t.records.slice(0, 6) })), suggestion: suggest(tables[0].headers), licence: tables[0].licence || null };
    }
    if (['geojson', 'json', 'kml', 'gpx'].includes(ext)) {
      const read = geo.readGeo(name, bytes);
      picked.set(token, { kind: 'geo', name, ...read });
      return { token, name, kind: 'geo', count: read.features.length, faults: read.faults.slice(0, 5), sample: read.features.slice(0, 5).map((f) => f.properties?.title || f.properties?.name || f.id) };
    }
    const sheets = ext === 'xlsx' ? tabular.readXlsx(bytes) : [{ name: name.replace(/\.[^.]+$/, ''), rows: tabular.parseCsv(bytes.toString('utf8'), ext === 'tsv' ? '\t' : tabular.sniff(bytes.toString('utf8'))) }];
    const tables = sheets.map((s) => ({ name: s.name, ...tabular.asRecords(s.rows) })).filter((t) => t.headers.length);
    if (!tables.length) throw new Error('That file has no table in it');
    picked.set(token, { kind: 'table', name, tables });
    return { token, name, kind: 'table', sheets: tables.map((t) => ({ name: t.name, headers: t.headers, count: t.records.length, sample: t.records.slice(0, 6) })), suggestion: suggest(tables[0].headers) };
  });

  const featuresOf = (input) => {
    const p = picked.get(input?.token);
    if (!p) throw new Error('Choose the file again');
    if (p.kind === 'geo') return { features: p.features, unplaced: [], counts: { exact: p.features.length, city: 0, country: 0 }, fields: [], name: p.name };
    const t = p.tables.find((x) => x.name === input.sheet) || p.tables[0];
    return { ...toFeatures(t.records, input.mapping || {}, t.headers), fields: (input.mapping?.properties || []).map((key) => ({ key, label: key })), name: p.name, licence: t.licence || null, sources: t.sources || [] };
  };

  ipcMain.handle('atlas:importPreview', async (_e, input) => {
    const out = featuresOf(input);
    return { placed: out.features.length, counts: out.counts, unplaced: out.unplaced.slice(0, 20), unplacedCount: out.unplaced.length };
  });

  ipcMain.handle('atlas:importCommit', async (_e, input) => {
    open();
    const out = featuresOf(input);
    if (!out.features.length) throw new Error('Nothing in this file could be placed on the map');
    const layer = await store.addDataLayer(input.path, {
      name: String(input.name || out.name.replace(/\.[^.]+$/, '')).slice(0, 120), features: out.features, fields: out.fields,
      source: { title: out.name, url: out.sources?.[0]?.path || null, licence: out.licence || 'unknown', redistributable: false, kind: 'file' },
    });
    picked.delete(input.token);
    return { layer, unplaced: out.unplaced.length };
  });

  ipcMain.handle('atlas:refresh', async (_e, { path: rel, layer, apply = false } = {}) => { open(); return store.refreshLayer(rel, String(layer), { apply, runRecipe: (r) => require('./atlas/recipes').run(r) }); });

  ipcMain.handle('atlas:annotate', async (_e, { path: rel, key, fields } = {}) => { open(); return store.annotate(rel, key, fields ?? null); });

  ipcMain.handle('atlas:exportLayer', async (_e, { path: rel, layer: id, format: fmt } = {}) => {
    open();
    if (!['geojson', 'csv', 'kml'].includes(fmt)) throw new Error('Unknown export format');
    const atlas = await store.open(rel);
    const layer = atlas.layers.find((l) => l.id === id);
    if (!layer) throw new Error('That layer is not in this atlas');
    const r = await dialog.showSaveDialog(getWindow(), { title: `Export ${layer.name}`, defaultPath: path.join(app.getPath('documents'), `${plainPath(layer.name)}.${fmt}`) });
    if (r.canceled || !r.filePath) return null;
    await fs.writeFile(r.filePath, geo.writeGeo(fmt, layer.features, layer.name));
    return { file: r.filePath, count: layer.features.length };
  });

  async function atlasFiles(rel) {
    const files = [];
    const walk = async (dir) => {
      for (const e of await vault.listDir(dir)) {
        const p = `${dir}/${e.name}`;
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory) await walk(p); else files.push(p.slice(rel.length + 1));
      }
    };
    await walk(rel);
    return files.filter((f) => PACKAGE_FILE.test(f));
  }

  ipcMain.handle('atlas:exportAtlas', async (_e, { path: relIn, includeData = false } = {}) => {
    open();
    const rel = store.atlasPath(relIn);
    const atlas = await store.open(rel);
    const sources = atlas.layers.filter((l) => l.kind === 'data').map((l) => ({ title: l.source?.title || l.name, url: l.source?.url || null, licence: l.source?.licence || 'unknown', redistributable: Boolean(includeData || l.source?.redistributable) }));
    const files = (await atlasFiles(rel)).filter((f) => includeData || !/^layers\/[^/]+\.geojson$/.test(f) || atlas.layers.find((l) => l.file === f)?.source?.redistributable);
    const r = await dialog.showSaveDialog(getWindow(), { title: 'Export atlas', defaultPath: path.join(app.getPath('documents'), `${plainPath(atlas.title)}.integraatlas`), filters: [{ name: 'Integra atlas', extensions: ['integraatlas'] }] });
    if (r.canceled || !r.filePath) return null;
    const entries = [];
    for (const f of files) {
      const bytes = await vault.readBytes(`${rel}/${f}`);
      entries.push({ path: f, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), read: () => bytes });
    }
    await writePackage(r.filePath, { kind: 'atlas', title: atlas.title, sources, appVersion: app.getVersion() }, entries, null);
    return { file: r.filePath, files: entries.length, withoutData: atlas.layers.filter((l) => l.kind === 'data').length && !includeData };
  });

  /** Unpack an `.integraatlas` into a new atlas folder (numbered if the name is taken); returns its path. */
  async function importAtlas(file) {
    open();
    let rel = null; const written = [];
    try {
      await readPackage(file, {
        expectKind: 'atlas',
        onManifest: async (m) => {
          const title = plainPath(String(m.title || 'Imported atlas')).slice(0, 100) || 'Imported atlas';
          let candidate = `${title}.atlas`, n = 2;
          while (await vault.exists(candidate)) candidate = `${title} (${n++}).atlas`;
          rel = candidate; await vault.mkdirp(`${rel}/layers`);
        },
        onEntry: async ({ path: p }, bytes) => {
          if (!PACKAGE_FILE.test(p)) return; // anything else in a package is ignored, never written
          if (p.endsWith('.json') || p.endsWith('.jsonl') || p.endsWith('.geojson') || p.endsWith('.geojsonl')) JSON.parse(p.endsWith('l') ? (bytes.toString().split('\n').find(Boolean) || '{}') : bytes.toString() || '{}');
          await vault.writeBytes(`${rel}/${p}`, bytes); written.push(`${rel}/${p}`);
        },
      });
    } catch (error) {
      for (const p of written.reverse()) await vault.trash(p, trash).catch(() => {}); // only what this import wrote
      throw error;
    }
    if (!(await vault.exists(`${rel}/atlas.json`))) await vault.writeBytes(`${rel}/atlas.json`, `${JSON.stringify(format.defaultManifest(), null, 2)}\n`);
    return rel;
  }

  ipcMain.handle('atlas:importAtlas', async () => {
    const r = await dialog.showOpenDialog(getWindow(), { title: 'Import an atlas', properties: ['openFile'], filters: [{ name: 'Integra atlas', extensions: ['integraatlas'] }], defaultPath: app.getPath('documents') });
    if (r.canceled || !r.filePaths[0]) return null;
    return importAtlas(r.filePaths[0]);
  });

  // An .integraatlas double-clicked in Finder (or passed on the command line): asked once, imported into the open
  // vault, then shown. Without an open vault it waits until one opens.
  const waiting = [];
  const deliver = async () => {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.webContents.isLoading() || !vault.isOpen) return;
    while (waiting.length) {
      const file = waiting.shift();
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'Import'], defaultId: 1, cancelId: 0, message: `Import “${path.basename(file, '.integraatlas')}” into this vault?` });
      if (response !== 1) continue;
      try { win.webContents.send('atlas:opened', await importAtlas(file)); }
      catch (e) { await dialog.showMessageBox(win, { type: 'warning', message: 'The atlas was not imported', detail: String(e.message || e) }); }
    }
  };
  const take = (file) => { waiting.push(file); deliver(); };
  if (desktopOpen) app.on('open-file', (event, file) => { if (!/\.integraatlas$/i.test(file)) return; event.preventDefault(); take(file); });
  if (desktopOpen) app.on('browser-window-created', (_e, created) => created.webContents.on('did-stop-loading', deliver));
  if (desktopOpen && (process.platform === 'win32' || process.platform === 'linux')) require('./desktopOpen').installDesktopOpen(app).onAtlas?.(take);
  return { importAtlas };
}

module.exports = { registerAtlasFiles };
