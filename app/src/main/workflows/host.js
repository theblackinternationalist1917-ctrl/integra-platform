'use strict';
const EventEmitter = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const Y = require('yjs');
const { WorkflowRuntime, domainPromise } = require('./runtime');
const { WorkflowMigration } = require('./migration');
const { createSecretStore } = require('../collab/secrets');
const { admitByAdmin } = require('../collab/admission');
const { hash, keys } = require('./crypto');
const { capture, assertCurrent } = require('../vaultBoundary');
const { readPrivateJson } = require('../collab/privateFile');
const { TaskIdentity } = require('../taskIdentity');
class WorkflowHost {
  constructor({ vault, collab, dataDir, protection, goals, courses, consumers = () => [] }) {
    Object.assign(this, { vault, collab, dataDir, goals, courses, consumers });
    this.locals = new Map(); this.localIds = new Map(); this.migrations = new WeakMap();
    this.observed = new WeakSet();
    this.identity = new TaskIdentity(path.join(dataDir, 'workflow-identities'));
    this.diskFences = new Map();
    this.secrets = createSecretStore(path.join(dataDir, 'workflow-secrets.json'), protection);
    this.fenceLegacy(goals, 'plan'); this.fenceLegacy(courses, 'course');
  }
  async current() {
    if (!this.vault.isOpen) throw new Error('Open a vault first');
    const owner = capture(this.vault); await this.collab.ready; assertCurrent(this.vault, owner);
    const id = await this.collab.service.forRoot(owner.root); assertCurrent(this.vault, owner);
    if (id) {
      const shared = this.collab.service.live(id);
      if (!shared?.workflows) throw new Error('Shared workflows are unavailable while the vault is paused');
      shared.workflows.resolveOverview = this.resolveOverview;
      return this.observe(shared.workflows);
    }
    if (!this.locals.has(owner.root)) this.locals.set(owner.root, this.local(owner.root));
    let runtime;
    try { runtime = await this.locals.get(owner.root); } catch (e) { this.locals.delete(owner.root); throw e; }
    assertCurrent(this.vault, owner); runtime.resolveOverview = this.resolveOverview; return this.observe(runtime);
  }
  observe(runtime) {
    if (!this.observed.has(runtime)) { this.observed.add(runtime); runtime.on('changed', () => this.onChanged?.()); }
    return runtime;
  }
  async local(root) {
    await this.identity.resolve(root);
    const identity = this.identity.keys.get(root); if (!identity) throw new Error('The vault folder is unavailable');
    const id = hash({ workflowIdentity: identity }).slice(0, 32);
    if (!this.localIds.has(id)) this.localIds.set(id, this.openLocal(root, id));
    try { const runtime = await this.localIds.get(id); runtime.shared.root = root; return runtime; }
    catch (e) { this.localIds.delete(id); throw e; }
  }
  async openLocal(root, id) {
    const device = keys.deviceFor(await this.secrets.device(), id);
    const self = { device: device.publicKey.toString('hex'), creator: true, ticket: null };
    const shared = Object.assign(new EventEmitter(), { id, root, dataDir: this.dataDir, device,
      local: true, epoch: 0,
      credential: admitByAdmin(id, device.secretKey, device.publicKey), adminPublicKey: device.publicKey, adminSecretKey: device.secretKey,
      permissions: { ready: true, locked: false, isCreator: true, isAdmin: () => true, hash: hash({ local: id }) },
      roster: { entry: d => d === self.device ? self : null, list: () => [self], isRevoked: () => false },
      docs: { index: new Y.Doc() }, peers: new Set() });
    return new WorkflowRuntime(shared).open();
  }
  async call(method, input = {}, guard = () => {}, { directUser = false } = {}) {
    if (JSON.stringify(input).length > 2 * 1024 * 1024) throw new Error('Workflow command too large');
    const owner = capture(this.vault), check = () => { assertCurrent(this.vault, owner); guard(); };
    const runtime = await this.current(); check();
    if (method === 'inspect') { const result = input.workflow ? await runtime.inspect(input.workflow, { head: input.head }) : await runtime.list(); check(); return result; }
    if (method === 'apply' || method === 'declareCompletion') {
      try { return await (method === 'apply' ? runtime.apply(input, check) : runtime.declareCompletion(input, { directUser, guard: check })); }
      catch (e) { if (e.code === 'WORKFLOW_CONFLICT') return { ok: false, code: e.code, conflict: true, requiresInspect: true, message: e.message }; throw e; }
    }
    if (method === 'prepareCredentials') return runtime.prepareCredentials(input.workflow);
    if (method === 'export') { const result = await runtime.exported(input.workflow); check(); return result; }
    if (method === 'pair') return require('./pairing').transfer(runtime, input, { directUser });
    if (method === 'acceptPair') return require('./pairing').accept(runtime, input, { directUser });
    throw new Error('Unknown workflow API');
  }
  async capabilities() {
    return { ...(await domainPromise).CAPABILITIES, completionRequiresDirectUser: true, groupHomes: 1, responsibilityControls: 1,
      activationReady: require('./migration').CONSUMERS.every(c => this.consumers().includes(c)) };
  }
  async migration() {
    const runtime = await this.current();
    if (!this.migrations.has(runtime)) this.migrations.set(runtime, new WorkflowMigration(runtime,
      { consumers: this.consumers, readSources: () => this.sources(runtime) }));
    return this.migrations.get(runtime);
  }
  async sources(runtime) {
    const out = [];
    if (this.goals) for (const summary of await this.goals.list()) {
      if (runtime.shared.local ? summary.shared : summary.shared?.vault !== runtime.shared.id) continue;
      const plan = await this.goals.raw(summary.id);
      out.push({ kind: 'plan', content: structuredClone(plan), material: await this.goals.material(plan.id),
        private: structuredClone(this.goals.personal?.get(plan.id) || {}) });
    }
    if (this.courses && runtime.shared.local) for (const summary of await this.courses.list()) out.push({ kind: 'course',
      content: await this.courses.course(summary.id), progress: await this.courses.progress(summary.id) });
    return out;
  }
  active(kind, id) {
    const shared = [...(this.collab.service.open?.values() || [])].map(o => o.shared?.workflows).filter(Boolean);
    return shared.some(r => r.checkpoint?.sources.some(s => s.kind === kind && s.id === id));
  }
  async assertLegacy(kind, id) {
    if (!id) return;
    await this.collab.ready;
    if (this.active(kind, id)) throw new Error('This plan uses the workflow API; legacy saves cannot change its responsibilities or completion');
    for (const base of [this.dataDir, this.collab.service.dataDir].filter(Boolean)) {
      const names = await fs.readdir(base).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
      for (const name of names.filter(n => /^[0-9a-f]{32}$/.test(n))) {
        const file = path.join(base, name, 'workflows', 'journal.json');
        const stat = await fs.stat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; }); if (!stat) continue;
        const key = `${stat.ino}:${stat.mtimeMs}:${stat.size}`; let cached = this.diskFences.get(file);
        if (cached?.key !== key) {
          const data = await readPrivateJson(file, 'workflow journal', 64 * 1024 * 1024);
          const checkpoints = Object.values(data.records || {}).filter(r => r.kind === 'checkpoint');
          cached = { key, sources: checkpoints.flatMap(r => r.sources) }; this.diskFences.set(file, cached);
        }
        if (cached.sources.some(s => s.kind === kind && s.id === id)) throw new Error('Use the workflow API for this upgraded plan');
      }
    }
    for (const promise of this.locals.values()) {
      const r = await promise;
      if (r.checkpoint?.sources.some(s => s.kind === kind && s.id === id)) throw new Error('Use the workflow API for this upgraded plan');
    }
  }
  fenceLegacy(store, kind) {
    if (!store) return;
    const methods = kind === 'plan' ? ['save', 'revise', 'put', 'update', 'remove', 'share', 'saveMaterial']
      : ['add', 'remove', 'saveProgress', 'cut', 'approve', 'check', 'step', 'submit'];
    for (const method of methods) {
      const original = store[method]; if (!original) continue;
      store[method] = async (...args) => {
        const id = typeof args[0] === 'object' ? args[0]?.id : args[0];
        await this.assertLegacy(kind, id); return original.apply(store, args);
      };
    }
    if (kind === 'plan') {
      const write = store.write;
      store.write = async (file, value) => {
        if (['plans', 'shared'].includes(path.basename(path.dirname(file)))) await this.assertLegacy(kind, path.basename(file, '.json'));
        return write.call(store, file, value);
      };
    }
  }
  async close() { for (const promise of this.localIds.values()) { const r = await promise; await r.close(); r.shared.docs.index.destroy(); } }
}
function registerWorkflows({ ipcMain, hostCalls, ...options }) {
  const host = new WorkflowHost(options);
  for (const method of ['inspect', 'apply', 'declareCompletion', 'prepareCredentials', 'export', 'pair', 'acceptPair'])
    ipcMain.handle(`workflows:${method}`, (_e, input) => host.call(method, input, () => {}, { directUser: true }));
  ipcMain.handle('workflows:capabilities', () => host.capabilities());
  // No completion, pairing, credential or migration write capability is offered to models.
  hostCalls['workflows.capabilities'] = () => host.capabilities();
  hostCalls['workflows.inspect'] = (input, guard) => host.call('inspect', input, guard);
  // Keep the existing assistant planner until its replacement can display these records.
  if (require('./migration').CONSUMERS.every(c => host.consumers().includes(c)))
    hostCalls['workflows.apply'] = (input, guard) => host.call('apply', input, guard);
  return host;
}
module.exports = { WorkflowHost, registerWorkflows };
