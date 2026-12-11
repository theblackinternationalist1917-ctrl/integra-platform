'use strict';
const { BoardService } = require('./service');
const { OverviewNotes } = require('./notes');
const { sendToWindow } = require('../windowEvents');
function registerBoards({ ipcMain, hostCalls, getWindow, ...options }) {
  const boards = new BoardService({ ...options, changed: () => sendToWindow(getWindow(), 'goals:changed') });
  const materials = new (require('./materials').BoardMaterials)({ ...options, boards });
  const notes = new OverviewNotes({ ...options, boards });
  let timer;
  options.workflows.onChanged = () => { clearTimeout(timer); timer = setTimeout(() => sendToWindow(getWindow(), 'goals:changed'), 120); timer.unref?.(); };
  options.workflows.resolveOverview = async note => {
    const scope = await notes.scope(); return notes.serial(async () => (await notes.resolve(scope, note)).content);
  };
  boards.validateOverview = async (before, value) => {
    if (value.kind !== 'note' || before.overview.note === value.note) return;
    if (!(await notes.choices()).notes.some(n => n.id === value.note)) throw new Error('Choose a note from General Pins');
  };
  const methods = {
    list: () => boards.list(), inspect: input => boards.inspect(input), create: input => boards.create(input),
    apply: input => boards.apply(input, { directUser: true }),
    coordinate: input => require('./coordination').coordinate(boards, input, { directUser: true }),
    activate: () => require('./coordination').activate(boards, { directUser: true }),
    groups: async () => {
      const runtime = await options.workflows.current();
      if (runtime.shared.local) return null;
      const state = require('../collabGroupsIpc').groupState(runtime.shared);
      const curricula = (await runtime.list()).filter(p => p.type === 'curriculum').map(p => ({ ...p, group: runtime.head(p.id).record.plan.group }));
      return { ...state, curricula, enabled: !!runtime.checkpoint, creator: runtime.shared.permissions.isCreator };
    },
    archive: async input => {
      const { capture, assertCurrent } = require('../vaultBoundary'), owner = options.vault.isOpen ? capture(options.vault) : null;
      const check = () => { if (owner) assertCurrent(options.vault, owner); };
      const current = await boards.inspect(input.source); check();
      if (!current.admin || current.revision !== input.expectedRevision) throw new Error('Board permission or revision changed');
      if (input.source.plan) await options.goals.remove(input.source.plan);
      else { const runtime = await options.workflows.current(); await runtime.apply({ operationId: input.operationId, action: 'edit', expectedRevision: input.expectedRevision,
        workflow: input.source.workflow, patch: { archived: true } }, check); }
      return { archived: true };
    },
    complete: async input => {
      const owner = options.vault.isOpen ? require('../vaultBoundary').capture(options.vault) : null, check = () => { if (owner) require('../vaultBoundary').assertCurrent(options.vault, owner); };
      if (typeof input.value !== 'boolean') throw new Error('Choose complete or reopen');
      if (input.source.plan) return boards.apply({ operationId: input.operationId, source: input.source, expectedRevision: input.expectedRevision,
        changes: [{ action: 'complete', id: input.item, value: input.value }] }, { directUser: true });
      const runtime = await options.workflows.current();
      await runtime.prepareCredentials(input.source.workflow);
      check();
      const view = await runtime.inspect(input.source.workflow), { context } = require('../workflows/commands'), actor = context(runtime);
      const slot = view.private.responsibilities.find(r => r.item === input.item && r.person === actor.person && r.state === 'required');
      if (!slot) throw new Error('This task is not your responsibility');
      if (!input.value && !runtime.shared.local && view.plan.items.find(i => i.id === input.item)?.policy === 'any') {
        if (typeof input.reason !== 'string' || !input.reason.trim()) throw new Error('Provide a reason for reopening the shared outcome');
        await require('../workflows/support').submit(runtime, { operationId: `reason_${input.operationId}`, workflow: input.source.workflow, expectedRevision: input.expectedRevision, item: input.item, reason: 'correction', message: input.reason }, check);
      }
      const result = await runtime.declareCompletion({ operationId: input.operationId, workflow: input.source.workflow,
        expectedRevision: input.expectedRevision, expectedRequirementRevision: slot.revision, slot: slot.id, value: input.value ? 'complete' : 'retract' }, { directUser: true, guard: check });
      return { ...await boards.inspect(input.source), completionPending: result.pending === true };
    },
    overview: source => notes.read(source), notes: () => notes.choices(), source: async input => {
      // A note the Overview just created was written by the app, which the vault's watcher does
      // not report; say so, so the tree lists it (and General Pins, which pins.js announces, can show it).
      const result = await notes.change(input);
      if (result?.created) sendToWindow(getWindow(), 'vault:changed');
      return result;
    },
    material: async input => {
      const plan = await options.goals.raw(input.source.plan), { walk } = require('../goals/store');
      const node = [...walk(plan.children)].find(h => h.node.id === input.item)?.node;
      const m = node?.materials?.find(m => require('node:crypto').createHash('sha256').update(JSON.stringify(m.path)).digest('hex').slice(0, 16) === input.material);
      if (!m) throw new Error('That material is no longer attached'); return options.openMaterial(plan.id, node.id, m.path);
    },
    import: async () => {
      const { app, dialog } = require('electron'), fs = require('node:fs/promises');
      const result = await dialog.showOpenDialog(getWindow(), { title: 'Import a plan', defaultPath: app.getPath('downloads'),
        filters: [{ name: 'Integra plans and boards', extensions: ['integraplan', 'integraboard'] }], properties: ['openFile'] });
      if (result.canceled || !result.filePaths[0]) return null;
      const file = result.filePaths[0];
      if (file.endsWith('.integraplan')) { const done = await options.importFile(file); return done ? { key: done.id } : null; }
      const { capture, assertCurrent } = require('../vaultBoundary'), owner = capture(options.vault), runtime = await options.workflows.current();
      const check = () => assertCurrent(options.vault, owner); check();
      if (!runtime.shared.local && !runtime.checkpoint) throw new Error('Shared workflow activation is required before importing this board here');
      if ((await fs.stat(file)).size > 2 * 1024 * 1024) throw new Error('Board package too large');
      const bytes = await fs.readFile(file); if (bytes.length > 2 * 1024 * 1024) throw new Error('Board package too large');
      const raw = JSON.parse(bytes.toString('utf8')); check();
      if (raw.format !== 'integra.board' || raw.version !== 1) throw new Error('Unsupported board package');
      const plan = structuredClone(raw.plan); plan.id = require('../goals/store').newId();
      runtime.domain.workflow(plan);
      if (plan.type !== 'goal' || plan.overview.kind !== 'inline') throw new Error('Import reusable board content with an inline Overview');
      await runtime.apply({ operationId: require('node:crypto').randomUUID(), action: 'import', expectedRevision: null, plan }, check);
      return { key: `workflow_${plan.id}` };
    },
    export: async source => {
      if (source.plan) throw new Error('Use the existing plan exporter');
      const { app, dialog } = require('electron'), fs = require('node:fs/promises'), path = require('node:path');
      const owner = require('../vaultBoundary').capture(options.vault), runtime = await options.workflows.current();
      const view = await runtime.inspect(source.workflow), overview = await notes.read(source);
      if (!overview.available) throw new Error('Recover the Overview note before exporting');
      const plan = runtime.domain.portable(view.plan, { overviewContent: overview.content });
      const result = await dialog.showSaveDialog(getWindow(), { title: 'Export board', defaultPath: path.join(app.getPath('documents'), `${view.plan.title.replace(/[/\\:*?"<>|]/g, '-')}.integraboard`), filters: [{ name: 'Integra board', extensions: ['integraboard'] }] });
      require('../vaultBoundary').assertCurrent(options.vault, owner);
      if (result.canceled) return;
      const guard = require('../externalWriteGuard').externalWriteGuard(options.writePermission, result.filePath, { create: true, metadata: true }); guard();
      await fs.writeFile(result.filePath, JSON.stringify({ format: 'integra.board', version: 1, plan }, null, 2)); return { exported: true };
    },
  };
  ipcMain.handle('boards:pickMaterials', async (_event, input) => {
    const { app, dialog } = require('electron');
    const owner = options.vault.isOpen ? require('../vaultBoundary').capture(options.vault) : null;
    const result = await dialog.showOpenDialog(getWindow(), { title: 'Attach resources', buttonLabel: 'Attach',
      defaultPath: owner?.root || app.getPath('documents'), properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return null;
    return materials.attach(input, result.filePaths, owner);
  });
  ipcMain.handle('boards:dropMaterials', (_event, input, files) => materials.attach(input, Array.isArray(files) ? files : []));
  for (const [name, fn] of Object.entries(methods)) ipcMain.handle(`boards:${name}`, (_event, input) => fn(input));
  hostCalls['boards.list'] = methods.list;
  hostCalls['boards.inspect'] = methods.inspect;
  hostCalls['boards.apply'] = (input, guard) => boards.apply(input, { guard });
  hostCalls['boards.overview'] = methods.overview;
  hostCalls['boards.coordinate'] = (input, guard) => require('./coordination').coordinate(boards, input, { guard });
  hostCalls['boards.groups'] = methods.groups;
  // The model may edit content through the same layer, but cannot declare completion or create files/pins.
  options.goals.resolveOverview = async plan => {
    if (plan.overview?.kind !== 'note') return plan;
    const view = await notes.read({ plan: plan.id });
    if (!view.available) throw new Error('Recover the Overview note before exporting');
    return { ...plan, overview: { kind: 'inline', note: null, content: view.content } };
  };
  const share = options.goals.share.bind(options.goals);
  options.goals.share = async (id, target) => {
    const plan = await options.goals.raw(id);
    if (plan.overview?.kind === 'note') {
      const scope = await notes.scope();
      if (scope.runtime.shared.local || scope.runtime.shared.id !== target.id) throw new Error('Open the destination shared vault before sharing this Overview');
      const resolved = await notes.serial(() => notes.resolve(scope, plan.overview.note));
      if (resolved.note !== plan.overview.note) await options.goals.revise(id, p => ({ ...p, overview: { kind: 'note', note: resolved.note, content: '' } }));
    }
    return share(id, target);
  };
  return { boards, notes };
}
module.exports = { registerBoards };
