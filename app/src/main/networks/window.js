'use strict';
const { app, ipcMain, dialog, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Networks } = require('./service');
const model = require('../collab/network');
const files = require('./files');
function registerNetworks({ collab, getMain, getVault, loadState, openWorkspace, kernel = null }) {
  const networks = new Networks({ service: collab.service, ready: collab.ready, dataDir: path.join(app.getPath('userData'), 'networks'), kernel });
  collab.service.networks = networks;
  const browser = require('./browserWindow').networkWindow();
  const window = () => browser.get();
  const requestOwner = new AsyncLocalStorage();
  const owningWindow = () => requestOwner.getStore() || window() || getMain();
  const uploads = new Map(); // tokens bind a native selection to one resource kind and network
  const drops = new (require('./drops').NetworkDrops)();
  const sendChanged = () => { for (const target of [window(), getMain()]) if (target && !target.isDestroyed()) target.webContents.send('networks:changed'); };
  const wired = new WeakSet(), warmTimers = new Map();
  const warm = id => { clearTimeout(warmTimers.get(id)); const timer = setTimeout(() => { warmTimers.delete(id); workspaces.warm(id).catch(() => {}); }, 300); timer.unref?.(); warmTimers.set(id, timer); };
  const wire = shared => {
    if (!shared || wired.has(shared)) return;
    wired.add(shared); warm(shared.id); shared.on('doc', id => { if (id === 'index') sendChanged(); if (id === 'index' || /\.md$/i.test(shared.docs.layout().get(id) || '')) warm(shared.id); });
  };
  collab.ready.then(() => { for (const live of collab.service.open.values()) wire(live.shared); });
  collab.service.on('changed', id => { wire(collab.service.live(id)); sendChanged(); });
  const handle = (name, fn) => ipcMain.handle('networks:' + name, async (event, ...args) => {
    const mainAllowed = ['create', 'invite', 'remove', 'leave', 'leaveWorkspace', 'linkVault', 'joinVault', 'reconnect', 'admin', 'configure', 'readDocument', 'editDocument', 'cover', 'list', 'state', 'join', 'save', 'upload', 'export', 'activate', 'openWorkspace', 'registerDrag', 'prepareDrop', 'publishFromVault', 'preview', 'previewFile', 'addToVault', 'pdfAsset'].includes(name) && event.sender === getMain()?.webContents;
    if (!mainAllowed && event.sender !== window()?.webContents) throw new Error('Only the Networks window can do this');
    if (name === 'publishFromVault' && !mainAllowed) throw new Error('Publish from the solo vault window');
    if (name === 'registerDrag' && !mainAllowed) throw new Error('Drag files from the solo vault window');
    return requestOwner.run(require('electron').BrowserWindow.fromWebContents(event.sender), () => fn(...args));
  });
  ipcMain.handle('networks:open', async (_event, id = null, tool = null) => { if (tool != null && (!id || !['goals', 'curriculum', 'atlas', 'news', 'community'].includes(tool))) throw new Error('Choose a network tool'); if (id && !(await networks.list()).some(n => n.id === id || n.workspaces?.some(w => w.id === id))) throw new Error('Join this network first'); browser.show(id, tool); return true; });
  handle('appearance', async () => { const prefs = (await loadState()).prefs || {}; return Object.fromEntries(['editor', 'zoom', 'fonts', 'palette', 'theme', 'density', 'corners', 'motion', 'logo'].map(k => [k, prefs[k]])); });
  handle('list', async () => ({ networks: await networks.list(), alias: (await collab.service.registry.read()).alias || '' }));
  handle('create', input => networks.create(input || {}));
  handle('join', input => networks.join(input || {}));
  handle('leaveWorkspace', id => require('./membership').leaveMembership({ networks, id, dialog, window: owningWindow(), leave, workspaceOnly: true }));
  handle('leave', id => require('./membership').leaveMembership({ networks, id, dialog, window: owningWindow(), leave }));
  handle('state', id => networks.state(id));
  const library = new (require('./library').NetworkLibrary)({ networks, getVault, trash: file => require('electron').shell.trashItem(file) });
  handle('preview', (id, resource, input) => library.preview(id, resource, input));
  handle('previewFile', (id, resource, input) => library.previewFile(id, resource, input));
  handle('addToVault', async token => { const result = await library.add(token); getMain()?.webContents.send('vault:changed'); return result; });
  handle('pdfAsset', (kind, filename) => require('../pdfFiles').pdfAsset(kind, filename));
  handle('registerDrag', input => drops.register(getVault(), input));
  handle('prepareDrop', async (id, kind, token) => {
    const state = await networks.state(id);
    if (state.collection || state.blocked) throw new Error('Choose a workspace and a publishing option you can edit');
    const prepared = await drops.prepare(getVault(), token, kind, async () => { const page = getMain(); if (!page) throw new Error('Open the source vault first'); const result = await require('../closeFlush').flushed(page, `network-drop-${Date.now()}`); if (!result.ok) throw new Error(result.error || 'Save the source work first');  }, kind === 'vault-template' ? await networks.current(id) : null);
    if (!prepared.files) return prepared;
    const upload = require('node:crypto').randomBytes(16).toString('hex');
    if (uploads.size >= 8) uploads.delete(uploads.keys().next().value);
    uploads.set(upload, { network: id, kind, files: prepared.files });
    return { token: upload, name: prepared.name, title: prepared.title };
  });
  handle('invite', async id => { clipboard.writeText(await networks.invite(id)); return { copied: true }; });
  handle('readDocument', (id, resource, path) => require('./editDocument').readDocument(networks, id, resource, path));
  handle('editDocument', (id, input) => require('./editDocument').editDocument(networks, id, input));
  handle('cover', (id, input) => require('./cover').changeCover({ networks, id, input, dialog, window: owningWindow() }));
  handle('configure', (id, input) => networks.configure(id, input));
  handle('save', async (id, input) => {
    if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['id', 'revision', 'kind', 'title', 'body', 'url', 'invite', 'upload'].includes(k))) throw new Error('Invalid resource');
    const { upload, ...value } = input;
    if (upload) {
      const picked = uploads.get(upload);
      if (!picked || picked.network !== id || picked.kind !== input.kind) throw new Error('Choose the template again');
      value.files = picked.files;
    }
    if (!input.id && ['vault-template', 'document-template', 'plan', 'curriculum', 'atlas', 'feeds'].includes(input.kind) && !upload) throw new Error('Choose a template to publish');
    const saved = await networks.save(id, value);
    if (upload) uploads.delete(upload);
    return saved;
  });
  handle('remove', async (id, resource, revision) => {
    await networks.remove(id, resource, revision);
    require('./content').tidy(await networks.current(id)).catch(() => {});
  });
  /** A template on demand, saved as one .integravault package: every file fetched first, then streamed into the package. */
  async function exportTemplate(id, item, ref) {
    const content = require('./content'), shared = await networks.current(id), list = await content.manifest(shared, ref);
    const result = await dialog.showSaveDialog(owningWindow(), { title: 'Save template', defaultPath: path.join(app.getPath('documents'), require('./libraryFiles').cleanTitle(item.title) + '.integravault'), properties: ['showOverwriteConfirmation'] });
    if (result.canceled || !result.filePath) return null;
    const p = collab.service.permission(path.dirname(result.filePath), path.basename(result.filePath), { create: true });
    if (!p.allowed) throw new Error(p.reason);
    for (const f of list) await content.ensure(shared, f.sha256, f.size);
    const store = content.storeFor(shared);
    await require('../packages/container').writePackage(result.filePath, { kind: 'vault', title: item.title, appVersion: app.getVersion() },
      list.map(f => ({ path: f.path, size: f.size, sha256: f.sha256, read: () => fileChunks(store.file(f.sha256)) })), null);
    return { saved: true, name: path.basename(result.filePath) };
  }
  async function* fileChunks(file) {
    const handle = await fs.open(file, 'r'), buffer = Buffer.alloc(1024 * 1024);
    try { for (let at = 0; ;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, at); if (!bytesRead) break; at += bytesRead; yield Buffer.from(buffer.subarray(0, bytesRead)); } }
    finally { await handle.close(); }
  }
  handle('upload', async (id, kind) => {
    const state = await networks.state(id);
    if (state.collection || state.blocked) throw new Error('You do not have permission to publish this resource');
    if (!['vault-template', 'document-template', 'plan', 'curriculum', 'atlas', 'feeds', 'work'].includes(kind)) throw new Error('Choose a template kind');
    const template = kind === 'vault-template';
    const result = await dialog.showOpenDialog(owningWindow(), { title: template ? 'Choose a folder or an Integra vault package' : 'Choose work or an Integra package to publish',
      properties: template ? ['openFile', 'openDirectory'] : ['openFile'],
      filters: [{ name: 'Integra templates', extensions: kind === 'vault-template' ? ['integravault'] : kind === 'plan' ? ['integraplan', 'integraboard'] : kind === 'curriculum' ? ['integracourse'] : kind === 'atlas' ? ['integraatlas'] : kind === 'feeds' ? ['md', 'opml', 'xml'] : ['md', 'txt', 'pdf', 'docx', 'xlsx', 'csv', 'slides', 'integraboard', 'integraplan', 'integracourse', 'integraatlas', 'integravault', 'opml'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const chosen = result.filePaths[0];
    let captured, skipped = [];
    if (template) {
      // Vault templates travel on demand (content.js): the index gets a reference, the files stay in this device's store.
      const shared = await networks.current(id), source = await fs.stat(chosen);
      try {
        const snap = source.isDirectory() ? await require('./content').snapshot(shared, require('./content').folderSources(chosen))
          : await require('./content').snapshotPackage(shared, chosen);
        captured = [require('./content').refFile(path.basename(chosen).replace(/\.integravault$/i, ''), snap.ref)]; skipped = snap.skipped;
      } catch (e) {
        if (e.code !== 'needs-secret') throw e;
        captured = await files.capture(chosen); // an encrypted package stays sealed, inline, as before
      }
    } else captured = await files.capture(chosen);
    const token = require('node:crypto').randomBytes(16).toString('hex');
    if (uploads.size >= 8) uploads.delete(uploads.keys().next().value);
    uploads.set(token, { network: id, kind, files: captured });
    return { token, name: template && /\.integraref$/i.test(captured[0].path) ? path.basename(chosen) : captured[0].path, skipped: skipped.slice(0, 50), skippedCount: skipped.length };
  });
  handle('export', async (id, resource) => {
    const item = await networks.resource(id, resource);
    if (!item.files.length) throw new Error('This resource has no template attached');
    const ref = require('./content').parseRef(item);
    if (ref) return exportTemplate(id, item, ref);
    const file = item.files[0];
    const result = await dialog.showSaveDialog(owningWindow(), { title: 'Save template', defaultPath: path.join(app.getPath('documents'), file.path), properties: ['showOverwriteConfirmation'] });
    if (result.canceled || !result.filePath) return null;
    const check = () => {
      const p = collab.service.permission(path.dirname(result.filePath), path.basename(result.filePath), { create: true });
      if (!p.allowed) throw new Error(p.reason);
    };
    check(); await fs.writeFile(result.filePath, Buffer.from(file.base64, 'base64'), { flag: 'wx' });
    return { saved: true, name: path.basename(result.filePath) };
  });
  handle('linkVault', async id => {
    const state = await networks.state(id);
    if (!state.canEdit || state.blocked) throw new Error('You do not have permission to link vaults');
    const result = await dialog.showOpenDialog(owningWindow(), { title: 'Choose a shared vault to link to this network', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const vaultId = await collab.service.forRoot(result.filePaths[0]);
    if (!vaultId || vaultId === id || !(await networks.entries()).some(([key]) => key === vaultId)) throw new Error('Choose another network workspace');
    const invite = await collab.service.invite(vaultId), decoded = require('../collab/keys').decodeInvite(invite);
    return networks.save(id, { kind: 'vault', title: decoded.name, body: '', invite, revision: -1 });
  });
  handle('joinVault', async (id, resource) => {
    const item = await networks.resource(id, resource);
    if (item.kind !== 'vault') throw new Error('Choose a linked vault');
    const idJoined = await networks.join({ invite: item.invite, alias: (await collab.service.registry.read()).alias });
    return { id: idJoined, name: item.title };
  });
  handle('openWorkspace', async (id, note) => {
    const page = getMain(), vault = getVault(), owner = vault.isOpen ? require('../vaultBoundary').capture(vault) : null;
    if (page) { const result = await require('../closeFlush').flushed(page, `network-workspace-${Date.now()}`); if (!result.ok) throw new Error(result.error || 'Save the current work first'); }
    if (owner) require('../vaultBoundary').assertCurrent(vault, owner); else if (vault.isOpen) throw new Error('Vault changed; try again');
    const shared = await networks.current(id); await openWorkspace(shared.root, typeof note === 'string' && note.length < 1024 ? note : null); return { opened: true };
  });
  handle('admin', async (id, device, on) => { await networks.current(id); return collab.service.setAdmin(id, device, on); });
  handle('reconnect', async id => { if (!(await networks.entries()).some(([key]) => key === id)) throw new Error('Join this network first'); await collab.service.resync(id); });
  const workspaces = new (require('./workspace').NetworkWorkspaces)({ networks, getWindow: () => window() || getMain() });
  ipcMain.handle('networks:feature', async (event, id, channel, args) => {
    if (event.sender !== getMain()?.webContents && event.sender !== window()?.webContents) throw new Error('Only the main or Networks window can use network features');
    return workspaces.invoke(id, channel, args, event);
  });
  handle('activate', (id, resource) => workspaces.activate(id, resource));
  handle('publishFromVault', async (id, input) => {
    const vault = getVault(), owner = require('../vaultBoundary').capture(vault);
    if (!input || typeof input.path !== 'string' || typeof input.title !== 'string') throw new Error('Choose a saved note or file to publish');
    const rel = vault.checkPath(input.path), bytes = await vault.readBytes(rel);
    require('../vaultBoundary').assertCurrent(vault, owner);
    if (bytes.length > 5 * 1024 * 1024) throw new Error('Experimental publications are limited to 5 MB');
    const published = await networks.save(id, { kind: 'work', title: input.title, body: input.body || '', revision: -1,
      files: [{ path: path.basename(rel), base64: bytes.toString('base64') }] });
    sendChanged(); return published;
  });
  async function leave(id) {
    const page = window();
    for (const owner of new Set([page, getMain()].filter(Boolean))) {
      const result = await require('../closeFlush').flushed(owner, `network-leave-${Date.now()}-${id}`);
      if (!result.ok) throw new Error(result.error || 'Finish saving the network’s open work before leaving');
    }
    await workspaces.release(id); await networks.leave(id); sendChanged();
    if (page && !page.isDestroyed()) page.webContents.send('networks:left', id);
  }
  return { networks, open: id => browser.show(id), thumbs: request => workspaces.thumbs(request), leave };
}
module.exports = { registerNetworks };
