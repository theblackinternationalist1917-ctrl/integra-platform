'use strict';
/*
 * Integra Clean-Slate Unified Kernel Facade (`src/kernel/index.js`).
 *
 * Composes all main-process kernels — Fractal Mesh, WorkspaceGraph, CapGate,
 * VaultGraphSync, NetworkCommonsBridge, Integra Studio Sandbox, Public Commons,
 * Local Multi-LoRA Registry, and Engine HostCalls — cleanly onto the preserved Electron shell.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const mesh = require('./mesh');
const { CapGate } = require('./cap/lease');
const { WorkspaceGraph } = require('./graph/workspaceGraph');
const { StudioSandbox } = require('./studio/sandbox');
const { LocalModelRegistry } = require('./localRegistry');
const { VaultGraphSync } = require('./vaultSync');
const { NetworkCommonsBridge } = require('./networkBridge');
const { createKernelHostCalls } = require('./hostCalls');
const proposalApply = require('./proposalApply');
const surfaceAdapters = require('./surfaceAdapters');

const DEFAULT_SCOPE_CONFIG = Object.freeze({
  scopes: { vault: true, inbox: true, plans: true, atlasNews: true, studio: true, sealed: false },
});

class IntegraKernel {
  constructor({ dataDir, identity = null, dbPath = null, pdfWorker = null, hardwareOverride = null }) {
    this.dataDir = path.resolve(dataDir);
    this.identity = identity || mesh.generateIdentity();
    this.cas = new mesh.CasStore(path.join(this.dataDir, 'cas'));
    this.topology = new mesh.FractalTopology(this.identity);
    this.commons = new mesh.CommonsCatalog();
    this.capGate = new CapGate();
    this.graph = new WorkspaceGraph({
      capGate: this.capGate,
      dbPath: dbPath || path.join(this.dataDir, 'workspace.v2.sqlite'),
      pdfWorker,
    });
    this.studio = new StudioSandbox({ capGate: this.capGate, graph: this.graph });
    this.models = new LocalModelRegistry(path.join(this.dataDir, 'models'), hardwareOverride);
    this.vaultSync = new VaultGraphSync({ kernel: this });
    this.networks = new NetworkCommonsBridge({ kernel: this });
    this.collective = new mesh.CollectiveTransport({ kernel: this });
    this.proposals = proposalApply;
    this.scopeConfig = { scopes: { ...DEFAULT_SCOPE_CONFIG.scopes } };
    this.activeLease = null;
  }

  async open() {
    await this.cas.open();
    if (!this.topology.scopes.has('solo-local')) {
      this.topology.createScope({ id: 'solo-local', kind: 'solo', title: 'Local Cell' });
    }
    this.refreshDefaultLease();
    return this;
  }

  /** Mint/refresh the live UI Scope Bar's default CapGate lease based on toggled Read Scopes. */
  refreshDefaultLease() {
    const s = this.scopeConfig.scopes;
    const readScopes = [];
    if (s.vault || s.plans || s.atlasNews) readScopes.push('solo://');
    if (s.inbox) readScopes.push('subnet://', 'global://');
    const areas = ['general'];
    if (s.sealed) areas.push('sealed-vault', 'sealed-ops');
    this.activeLease = this.capGate.mintLease({
      actor: 'local-agent',
      requesterPubkey: this.identity.publicKey,
      userReadScopes: readScopes,
      aclReadableAreas: areas,
      allowSealedAreas: Boolean(s.sealed),
      writeScopes: ['solo://', 'subnet://', 'global://'],
    });
    return this.activeLease;
  }

  setScopeConfig(next = {}) {
    if (next.scopes && typeof next.scopes === 'object') {
      for (const k of Object.keys(DEFAULT_SCOPE_CONFIG.scopes)) {
        if (typeof next.scopes[k] === 'boolean') this.scopeConfig.scopes[k] = next.scopes[k];
      }
    }
    if (!this.scopeConfig.scopes.vault) this.vaultSync.clear();
    const lease = this.refreshDefaultLease();
    return { ...this.scopeConfig, leaseId: lease.leaseId };
  }

  /** Build the host-call map handed straight into Integra's Python engine (`engineHostCalls.js`). */
  hostCalls({ onStudioEvent = () => {}, onProposal = () => {} } = {}) {
    return createKernelHostCalls({
      kernel: this,
      getDefaultLease: () => this.activeLease || this.refreshDefaultLease(),
      onStudioEvent,
      onProposal,
    });
  }

  /** Index any universal `.integra` package straight into WorkspaceGraph so Red & Blue can read it. */
  async mountPackageIntoGraph(manifest, { scope = 'solo', scopeId = 'solo-local', areaId = 'general', peers = [] } = {}) {
    const manifestHash = mesh.verifyPackageManifest(manifest);
    const files = await mesh.readPackageFiles(manifest, this.cas, { peers });
    const indexed = [];
    const baseUri = scope === 'global'
      ? `global://${scopeId}/pkg/${manifest.kind}/${manifest.id}`
      : scope === 'subnet'
        ? `subnet://${scopeId}/pkg/${manifest.kind}/${manifest.id}`
        : `solo://${scopeId}/pkg/${manifest.kind}/${manifest.id}`;

    for (const [relPath, buf] of Object.entries(files)) {
      const uri = `${baseUri}/${relPath}`;
      const isJsonDomain = relPath.endsWith('.json')
        && ['plan', 'atlas', 'news_set', 'curriculum', 'browser_clip'].includes(manifest.kind);
      const res = await this.graph.indexItem({
        uri, scope, areaId, kind: isJsonDomain ? manifest.kind : 'file',
        title: `${manifest.title} — ${relPath}`, bytes: buf, rev: manifestHash.slice(0, 16),
      });
      indexed.push(res);
    }
    return { manifestHash, baseUri, indexed };
  }

  lockOrSwitch(reason = 'vault-switch') {
    this.vaultSync.clear();
    this.graph.wipeSealed();
    const res = this.capGate.invalidateAll(reason);
    this.activeLease = null;
    return res;
  }

  close() {
    this.capGate.invalidateAll('shutdown');
    this.vaultSync.clear();
    this.graph.close();
  }
}

/** Wire the clean-slate kernel cleanly onto Electron's `protocol` and `ipcMain`. */
function registerKernelBridge({ ipcMain, protocol, kernel, desktopModules, dialog = null, getWindow = () => null, getVault = () => null, emitStudio = () => {} }) {
  if (protocol?.handle) {
    protocol.handle('integra-studio', (req) => {
      const url = new URL(req.url);
      const res = kernel.studio.serveProtocolResponse(url.hostname);
      return new Response(res.body, { status: res.status, headers: res.headers });
    });
  }
  if (!ipcMain?.handle) return;

  ipcMain.handle('kernel:status', () => ({
    pubkey: kernel.identity.publicKey,
    scopes: kernel.topology.listScopes(),
    models: kernel.models.summary(),
    scopeConfig: kernel.scopeConfig,
    leaseId: kernel.activeLease?.leaseId || kernel.refreshDefaultLease().leaseId,
    indexedCount: kernel.vaultSync.indexedCount,
    generation: kernel.capGate.generation,
  }));
  ipcMain.handle('kernel:scope:get', () => ({
    ...kernel.scopeConfig,
    leaseId: (kernel.activeLease || kernel.refreshDefaultLease()).leaseId,
  }));
  ipcMain.handle('kernel:scope:set', (_e, next) => kernel.setScopeConfig(next));
  ipcMain.handle('kernel:vault:sync', () => kernel.scopeConfig.scopes.vault
    ? kernel.vaultSync.syncVault(getVault())
    : { indexed: 0, skipped: 0 });
  ipcMain.handle('kernel:browser:clip', (_e, opts) => kernel.vaultSync.captureBrowserClip(opts));
  ipcMain.handle('kernel:lease:mint', (_e, opts) => kernel.capGate.mintLease(opts));
  ipcMain.handle('kernel:lease:grantDomain', (_e, leaseId, host) => kernel.capGate.grantSessionDomain(leaseId, host));
  ipcMain.handle('kernel:lease:grantMesh', (_e, leaseId, on) => kernel.capGate.grantSessionMeshDispatch(leaseId, on));
  ipcMain.handle('kernel:graph:browse', (_e, leaseId, opts) => kernel.graph.browse(leaseId || kernel.activeLease, opts));
  ipcMain.handle('kernel:graph:search', (_e, leaseId, opts) => kernel.graph.search(leaseId || kernel.activeLease, opts));
  ipcMain.handle('kernel:graph:read', (_e, leaseId, opts) => kernel.graph.read(leaseId || kernel.activeLease, opts));
  ipcMain.handle('kernel:studio:emit', (_e, leaseId, opts) => {
    const res = kernel.studio.emit(leaseId || kernel.activeLease || kernel.refreshDefaultLease(), opts);
    emitStudio({ type: 'studio_widget', ...res, title: opts?.title || res.widgetId });
    return res;
  });
  ipcMain.handle('kernel:studio:diagnostic', (_e, widgetId, type, payload) =>
    kernel.studio.recordDiagnostic(widgetId, type, payload));
  ipcMain.handle('kernel:studio:diagnostics', (_e, widgetId) => kernel.studio.getDiagnostics(widgetId));
  ipcMain.handle('kernel:studio:export', (_e, widgetId, opts) =>
    kernel.studio.exportAsPackage(widgetId, { cas: kernel.cas, identity: kernel.identity, ...(opts || {}) }));
  ipcMain.handle('kernel:studio:promote', (_e, widgetId, opts) => kernel.studio.preparePluginPromotion(widgetId, opts));
  ipcMain.handle('kernel:network:createScope', (_e, opts) => kernel.networks.createNetworkScope(opts));
  ipcMain.handle('kernel:network:publish', (_e, opts) => kernel.networks.publishPackage(opts));
  ipcMain.handle('kernel:network:inbox', (_e, scopeId, opts) => kernel.networks.listInbox(scopeId, opts));
  ipcMain.handle('kernel:commons:search', (_e, opts = {}) => {
    const results = kernel.commons.search(opts);
    const limit = Number.isInteger(opts.limit) ? Math.max(0, Math.min(opts.limit, 100)) : results.length;
    return results.slice(0, limit).map(({ manifestHash, kind, title, author, totalBytes, summary }) =>
      ({ manifestHash, kind, title, author, totalBytes, summary }));
  });
  ipcMain.handle('kernel:commons:install', (_e, hash, opts) => {
    if (kernel.commons.entries.get(hash)?.manifest.kind === 'module') {
      if (!desktopModules || (opts?.targetScopeId && opts.targetScopeId !== 'solo-local')) throw new Error('Install modules from the desktop Hub');
      return desktopModules.install(hash);
    }
    return kernel.networks.installFromCommons(hash, opts);
  });
  ipcMain.handle('kernel:commons:seeds', () => kernel.networks.listRemoteSeeds());
  ipcMain.handle('kernel:commons:addSeed', (_e, url, opts) => kernel.networks.addRemoteSeed(url, opts));
  ipcMain.handle('kernel:commons:removeSeed', (_e, url) => kernel.networks.removeRemoteSeed(url));
  ipcMain.handle('kernel:commons:syncSeeds', (_e, opts) =>
    kernel.networks.syncCommonsFromSeeds({ query: opts?.query, acceptApprovals: desktopModules?.acceptApprovals }));
  ipcMain.handle('kernel:commons:importFile', async (_e, opts = {}) => {
    if (!dialog?.showOpenDialog) throw new Error('File picker unavailable');
    const picked = await dialog.showOpenDialog(getWindow(), {
      title: 'Import universal .integra package',
      properties: ['openFile'],
      filters: [{ name: 'Integra packages', extensions: ['integra'] }],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return null;
    const bytes = await fs.readFile(picked.filePaths[0]);
    return kernel.networks.importPortableArchive(bytes, { registerCommons: true, ...(opts || {}) });
  });
  ipcMain.handle('kernel:commons:exportFile', async (_e, manifestHash) => {
    if (!dialog?.showSaveDialog) throw new Error('Save dialog unavailable');
    const entry = kernel.commons.entries.get(manifestHash);
    if (!entry) throw new Error('Package not found in Commons catalog');
    const safeName = String(entry.manifest.title || 'package').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60) || 'package';
    const res = await dialog.showSaveDialog(getWindow(), {
      title: 'Export universal .integra package',
      defaultPath: `${safeName}.integra`,
      filters: [{ name: 'Integra packages', extensions: ['integra'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const archive = await mesh.exportArchive(entry.manifest, kernel.cas);
    await fs.writeFile(res.filePath, archive);
    return { saved: true, path: res.filePath, bytes: archive.length };
  });
  ipcMain.handle('kernel:collective:status', () => ({
    localCard: kernel.collective.buildLocalCard(),
    peers: kernel.collective.listPeerCards(),
    loras: kernel.collective.listLoraDeltas(),
  }));
  ipcMain.handle('kernel:collective:peers', () => kernel.collective.listPeerCards());
  ipcMain.handle('kernel:collective:dispatch', (_e, opts = {}) => kernel.collective.dispatchTask({
    leaseId: opts.leaseId || (kernel.activeLease || kernel.refreshDefaultLease()).leaseId,
    peerId: opts.peerId,
    task: opts.task,
    scopeId: opts.scopeId || null,
  }));
  ipcMain.handle('kernel:collective:publishLora', (_e, opts) => kernel.collective.publishLoraDelta(opts));
  ipcMain.handle('kernel:collective:listLoras', (_e, opts) => kernel.collective.listLoraDeltas(opts));
  ipcMain.handle('kernel:models:register', (_e, opts) => kernel.models.registerModel(opts));
  ipcMain.handle('kernel:models:registerAdapter', (_e, opts) => kernel.models.registerAdapter(opts));
}

module.exports = {
  IntegraKernel,
  registerKernelBridge,
  mesh,
  CapGate,
  WorkspaceGraph,
  StudioSandbox,
  LocalModelRegistry,
  VaultGraphSync,
  NetworkCommonsBridge,
  createKernelHostCalls,
  surfaceAdapters,
};
