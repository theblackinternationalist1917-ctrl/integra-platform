'use strict';
/*
 * Goals (goals/*.js), offered to the window: the plans, the AI that writes plans and problem
 * sets, and reminders as system notifications. A notification clicked brings the window up at
 * that goal; with no window open, the goal waits for the next one (`goals:takeFocus`).
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, ipcMain, Notification, shell } = require('electron');
const { GoalStore, attachChosen, walk } = require('./goals/store');
const { Reminders } = require('./goals/reminders');
const { goalsAi, convert } = require('./goals/ai');
const { branchPlanning } = require('./goals/branchPlanning');
const { checkpointPlanning } = require('./goals/checkpointPlanning');
const { assistantPlans } = require('./goals/generatedPlan');
const { registerSharing } = require('./goalsShareIpc');
const { sendToWindow } = require('./windowEvents');
const { confirmExternalOpen } = require('./securityPolicy');
const { contained } = require('./vaultBoundary');

function registerGoals({ vault, engine, getWindow, showApp, loadState, writePermission, agenda = null }) {
  const store = new GoalStore(app.getPath('userData'));
  // Plans shared through shared vaults (sharedAgenda.js). A member's change is announced to the page
  // and its dates reminded; this Mac's own changes come back to the page as return values.
  if (agenda) {
    store.useShared(agenda);
    store.onDrift = () => sendToWindow(getWindow(), 'goals:changed');
    agenda.on('changed', () => { reminders.check().catch(() => {}); sendToWindow(getWindow(), 'goals:changed'); });
  }
  const ai = goalsAi({ engine, store, vault });
  const branch = branchPlanning({ engine, store });
  const drafts = checkpointPlanning({ engine, store, ai, vault });
  let focus = null;
  // The page's own changes come back to it as return values, so they are not echoed as
  // `goals:changed` (which would swap its copy of a plan out from under a note being typed).
  // Only changes the page did not make — a set failed by its date — are announced.
  const changed = () => { reminders.check().catch(() => {}); };

  const reminders = new Reminders({
    store,
    notify({ title, body, planId, nodeId }) {
      if (!Notification.isSupported()) return;
      const note = new Notification({ title, body });
      note.on('click', () => {
        focus = { planId, nodeId };
        const win = getWindow();
        if (win && !win.isDestroyed()) { win.show(); win.focus(); if (sendToWindow(win, 'goals:focus', focus)) focus = null; }
        else showApp();
      });
      note.show();
    },
    badge: (count) => {
      if (process.platform === 'darwin') app.dock?.setBadge(count ? String(count) : '');
      else if (process.platform === 'win32') require('./taskbarBadge').setTaskbarBadge(require('electron').BrowserWindow.getAllWindows(), count);
    },
    changed: () => sendToWindow(getWindow(), 'goals:changed'),
  });
  app.whenReady().then(() => reminders.start());

  // The engine's word on a plan or set being written, for the page's progress line.
  engine.subscribe((event) => {
    if (event.type === 'goals_progress') sendToWindow(getWindow(), 'goals:progress', event.message);
  });

  const str = (v) => String(v ?? '');
  const after = (fn) => async (...args) => { const out = await fn(...args); changed(); return out; };
  ipcMain.handle('goals:list', () => store.list());
  ipcMain.handle('goals:save', after((_e, plan) => store.save(plan)));
  ipcMain.handle('goals:remove', after((_e, id) => store.remove(str(id))));
  ipcMain.handle('goals:available', () => ai.available());
  ipcMain.handle('goals:plan', after((_e, input) => ai.plan(input || {}, (text) => sendToWindow(getWindow(), 'goals:progress', text))));
  const draftProgress = text => sendToWindow(getWindow(), 'goals:progress', text);
  ipcMain.handle('goals:draft', after((_e, input) => drafts.start(input || {}, draftProgress)));
  ipcMain.handle('goals:drafts', () => drafts.list());
  ipcMain.handle('goals:resumeDraft', after((_e, id) => drafts.resume(str(id), draftProgress)));
  ipcMain.handle('goals:discardDraft', (_e, id) => drafts.remove(str(id)));
  // Revising one branch of a plan that already exists: only that branch is written; every other
  // branch, id and canvas position is kept (goals/branchPlanning.js).
  ipcMain.handle('goals:expand', after((_e, planId, branchId, options) => branch.expand(str(planId), str(branchId), options || {}, (text) => sendToWindow(getWindow(), 'goals:progress', text))));
  ipcMain.handle('goals:repair', after((_e, planId, branchId, problem, options) => branch.repair(str(planId), str(branchId), str(problem), options || {}, (text) => sendToWindow(getWindow(), 'goals:progress', text))));
  // Reading a plan's goals against the material it was written from (the engine's source check);
  // read-only, so no `after` and no reminder sweep. Returns the report, or null with no material.
  ipcMain.handle('goals:sourceCheck', (_e, planId) => branch.sourceCheck(str(planId)));
  ipcMain.handle('goals:problems', after((_e, planId, nodeId, options) => ai.problems(str(planId), str(nodeId), options || {})));
  ipcMain.handle('goals:submit', after((_e, planId, nodeId, answers) => ai.submit(str(planId), str(nodeId), answers || {})));
  ipcMain.handle('goals:dispute', after((_e, planId, nodeId, attemptId, qid) => ai.dispute(str(planId), str(nodeId), str(attemptId), str(qid))));
  ipcMain.handle('goals:convert', (_e, name, bytes) => convert(str(name), bytes));
  // Materials: the system's own file picker, opened at the vault. Vault files come back as paths
  // for the page to attach (they open inside Integra); files from anywhere else are attached here,
  // and only here, since they open in their default app.
  ipcMain.handle('goals:pickMaterials', async (_e, planId, nodeId) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Attach to this goal', buttonLabel: 'Attach', defaultPath: vault.isOpen ? vault.root : app.getPath('documents'),
      message: 'Choose notes or files — from this vault, or anywhere on your computer', properties: ['openFile', 'multiSelections'],
    });
    return canceled ? { paths: [], external: 0, plan: null } : chosen(str(planId), str(nodeId), filePaths);
  });
  // Files dropped from Finder. Their paths come from the preload, out of the dropped File objects
  // themselves (webUtils) — a page cannot make one up — so they are as chosen as the picker's.
  ipcMain.handle('goals:dropMaterials', async (_e, planId, nodeId, filePaths) => {
    const files = (Array.isArray(filePaths) ? filePaths : []).filter((f) => typeof f === 'string' && path.isAbsolute(f))
      .filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }).slice(0, 50);
    return chosen(str(planId), str(nodeId), files);
  });
  const chosen = (planId, nodeId, files) => attachChosen(store, vault.isOpen ? vault.root : null, planId, nodeId, files);

  // Clicking a material: in this vault, the page opens it; anything else opens in its default app —
  // an attached outside file, or a note from another vault Integra has opened before.
  const openMaterial = async (planId, nodeId, file) => {
    const plan = await store.raw(str(planId));
    const node = [...walk(plan.children)].find((hit) => hit.node.id === str(nodeId))?.node;
    const m = node?.materials?.find((x) => x.path === file);
    if (!m) throw new Error('That is no longer attached to this goal');
    if (!m.external && vault.isOpen && m.vault === vault.root) { vault.resolve(m.path); return { inApp: m.path }; }
    if (!m.external && !((await loadState()).recentVaults || []).includes(m.vault)) throw new Error(`${m.name} is in a vault Integra no longer knows`);
    const target = m.external ? m.path : contained(m.vault, m.path);
    if (!fs.existsSync(target)) throw new Error(`${m.name} is no longer at ${target}`);
    const approved = await confirmExternalOpen(dialog, getWindow(), target);
    if (!m.external && contained(m.vault, m.path) !== approved) throw new Error('Material changed');
    const problem = await shell.openPath(approved);
    if (problem) throw new Error(problem);
    return { opened: true };
  };
  ipcMain.handle('goals:openMaterial', (_e, planId, nodeId, file) => openMaterial(planId, nodeId, file));
  // Sharing: export, import, Finder, the community hub (goalsShareIpc.js).
  const sharing = registerSharing({ store, vault, getWindow, showApp, loadState, changed, writePermission });
  ipcMain.handle('goals:vaultRoot', () => (vault.isOpen ? vault.root : null));
  // Sharing a plan with the shared vault the window has open: everyone there sees it from then on.
  const openShared = async () => (agenda && vault.isOpen ? agenda.forRoot(vault.root) : null);
  ipcMain.handle('goals:sharedVault', async () => {
    const shared = await openShared();
    return shared ? { name: shared.name, blocked: shared.blocked } : null;
  });
  ipcMain.handle('goals:shareWithVault', after(async (_e, planId) => {
    const shared = await openShared();
    if (!shared) throw new Error('This vault is not shared');
    return store.share(str(planId), shared);
  }));
  // Asked by each window as it loads: a reminder clicked meanwhile, and plan files opened meanwhile.
  ipcMain.handle('goals:takeFocus', () => { const taken = focus; focus = null; setTimeout(sharing.drain, 0); return taken; });

  const hostCalls = assistantPlans({ store, changed: () => { changed(); sendToWindow(getWindow(), 'goals:changed'); } });
  return { store, reminders, hostCalls, ai, branch, openMaterial, importFile: sharing.importFile };
}

module.exports = { registerGoals };
