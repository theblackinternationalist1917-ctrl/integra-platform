'use strict';
// Each network owns a Vault and existing feature services. The app's solo Vault never switches.
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { app, dialog, shell } = require('electron');
const { Vault } = require('../vault');
const { VaultIndex } = require('../vaultIndex');
const { GoalStore } = require('../goals/store');
const { CourseStore } = require('../goals/courses');
class NetworkWorkspaces {
  constructor({ networks, getWindow }) { Object.assign(this, { networks, getWindow }); this.open = new Map(); this.owner = new AsyncLocalStorage(); }
  async workspace(id) {
    const shared = await this.networks.current(id);
    if (!this.open.has(id)) this.open.set(id, this.create(shared).catch(e => { this.open.delete(id); throw e; }));
    const scope = await this.open.get(id);
    if (scope.shared !== shared) { await scope.vault.close(); this.open.delete(id); return this.workspace(id); }
    return scope;
  }
  async create(shared) {
    const handlers = new Map(), ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
    const vault = new Vault(); await vault.open(shared.root);
    vault.writePermission = (rel, options) => this.networks.service.permission(shared.root, rel, options);
    vault.readPermission = () => require('../collab/contentAccess').access(shared);
    const index = new VaultIndex(vault); index.warm();
    const dataDir = path.join(app.getPath('userData'), 'network-work', shared.id);
    const goals = new GoalStore(dataDir), courses = new CourseStore(dataDir);
    const workflows = { current: async () => { await this.networks.current(shared.id); return shared.workflows; } };
    const getWindow = () => this.owner.getStore() || this.getWindow(), current = async () => ({ id: shared.id, shared });
    const atlas = require('../atlasIpc').registerAtlas({ ipcMain, vault, dialog, app, getWindow, desktopOpen: false, trash: p => shell.trashItem(p) });
    const news = require('../news/newsIpc').registerNews({ ipcMain, vault, index, dialog, getWindow, userData: dataDir, onChanged: () => getWindow()?.webContents.send('networks:changed') });
    const pins = { general: async () => ({ pins: [], canPin: shared.permissions.isAdmin() }) };
    const boards = require('../boards/register').registerBoards({ ipcMain, hostCalls: {}, getWindow, vault, workflows, goals, pins, dataDir,
      writePermission: (...args) => this.networks.service.permission(...args),
      importFile: () => { throw new Error('Publish this plan package in Network assets, then choose Use in network'); } });
    const unavailable = async () => { throw new Error('Configure AI in a personal vault; publish its exported work to the network'); };
    const engine = { request: unavailable };
    const curricula = require('../curricula/register').registerCurricula({ ipcMain, workflows, courses, vault, dataDir, engine, available: async () => ({ ok: false }) });
    const wireChat = require('../collabChatIpc').registerChatIpc({ ipcMain, service: this.networks.service, current, getWindow, showing: () => true, vault });
    wireChat(shared);
    require('../collabGroupsIpc').registerGroupsIpc({ ipcMain, current, dialog, getWindow });
    const codes = require('../collabCodesIpc'); codes.registerCodesIpc({ ipcMain, service: this.networks.service, current });
    ipcMain.handle('collab:inspectInvite', (_e, invite) => codes.inspect(invite));
    ipcMain.handle('collab:join', async (_e, invite, alias) => {
      if (codes.inspect(invite).direct) return codes.joinDirect(this.networks.service, invite, alias);
      return { network: true, id: await this.networks.join({ invite, alias }) };
    });
    ipcMain.handle('collab:state', async () => ({ open: true, alias: (await this.networks.service.registry.read()).alias, vault: await this.networks.service.status(shared.id) }));
    ipcMain.handle('external:open', (_e, url) => { const u = new URL(String(url)); if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw new Error('Choose a web article'); return shell.openExternal(u.href); });
    ipcMain.handle('vault:tree', () => vault.tree());
    ipcMain.handle('vault:read', (_e, rel) => vault.read(rel));
    ipcMain.handle('goals:available', () => ({ ok: false }));
    ipcMain.handle('goals:list', () => goals.list());
    ipcMain.handle('goals:sharedVault', async () => ({ id: shared.id, name: (await this.networks.state(shared.id)).profile?.name || 'Network' }));
    for (const method of ['list', 'open', 'full', 'check', 'step', 'submit', 'remove']) ipcMain.handle('courses:' + method, (_e, ...args) => courses[method](...args));
    for (const method of ['available', 'drafts']) ipcMain.handle('courses:' + method, () => method === 'drafts' ? [] : { ok: false });
    ipcMain.handle('courses:import', async () => {
      const result = await dialog.showOpenDialog(getWindow(), { title: 'Import course into this network', properties: ['openFile'], filters: [{ name: 'Integra course', extensions: ['integracourse'] }] });
      return result.canceled || !result.filePaths[0] ? null : courses.addFile(result.filePaths[0]);
    });
    ipcMain.handle('courses:export', async (_e, id) => {
      const bytes = await courses.exported(id), title = JSON.parse(bytes).title.replace(/[/\\:]/g, '-');
      const result = await dialog.showSaveDialog(getWindow(), { title: 'Export course', defaultPath: `${title}.integracourse` });
      if (result.canceled) return null;
      await require('node:fs/promises').writeFile(result.filePath, bytes, { flag: 'wx' }); return { path: result.filePath };
    });
    shared.on('doc', () => { index.clear(); index.warm(); });
    shared.workflows.on('record', () => getWindow()?.webContents.send('networks:changed'));
    app.once('will-quit', () => { news.scheduler().stop(); index.clear(); vault.close().catch(() => {}); });
    return { shared, vault, index, handlers, atlas, news, boards, courses, curricula, dataDir };
  }
  async warm(id) {
    const shared = await this.networks.current(id);
    if (!shared.permissions.ready) return;
    const scope = await this.workspace(id); scope.news.scheduler().start(); await scope.news.scheduler().refresh();
  }
  async release(id) {
    const pending = this.open.get(id); if (!pending) return;
    const scope = await pending; scope.news.scheduler().stop(); scope.index.clear(); await scope.vault.close(); this.open.delete(id);
  }
  async thumbs(request) {
    for (const pending of this.open.values()) {
      const scope = await pending.catch(() => null); if (!scope) continue;
      try { await this.networks.current(scope.shared.id); } catch { continue; }
      const response = await scope.news.thumbs(request); if (response.status !== 404) return response;
    }
    return new Response(null, { status: 404 });
  }
  async invoke(id, channel, args, event = null) {
    if (typeof channel !== 'string' || !Array.isArray(args) || args.length > 10) throw new Error('Invalid network feature request');
    const scope = await this.workspace(id), fn = scope.handlers.get(channel);
    if (!fn) throw new Error('This action is not available in the network view');
    const owner = event?.sender && require('electron').BrowserWindow.fromWebContents(event.sender);
    return this.owner.run(owner || this.getWindow(), () => fn(event || { sender: this.getWindow()?.webContents }, ...args));
  }
  async activate(id, resource) {
    const scope = await this.workspace(id), item = await this.networks.resource(id, resource);
    if (!scope.shared.permissions.isAdmin()) throw new Error('A network administrator can activate shared plans, curricula, and assets');
    return require('./packages').activate(scope, item, resource);
  }
}
module.exports = { NetworkWorkspaces };
