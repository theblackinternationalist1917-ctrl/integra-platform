'use strict';
/**
 * The IPC surface: every capability the renderer has, and nothing else.
 *
 * Split from `main.js` when that file hit the line ceiling. The seam is the one the security
 * model already draws — `main.js` owns the process, the window and the protocol, and this
 * owns the list of things the renderer is allowed to ask for. Each handler validates its own
 * arguments, because the renderer displays note content and model output and neither is
 * trusted input.
 *
 * Nothing here is imported by the renderer; `preload.js` is the only bridge.
 */

const { app, BrowserWindow, dialog, ipcMain, shell, clipboard, systemPreferences, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { registerEngine, resolveEngineCommand } = require('./engineIpc');
const { EngineClient } = require('./engineClient');
const { registerProcedures } = require('./procedures');
const { registerUpdatesIpc } = require('./updatesIpc');
const { osCredentialProtection } = require('./credentialProtection');
const { sendToWindow } = require('./windowEvents');
const files = require('./vaultFiles');
const { uiPreferences, confirmExternalOpen } = require('./securityPolicy');
const { capture, assertCurrent, contained } = require('./vaultBoundary');
const { registerActivity } = require('./activityIpc');
const { registerGoals } = require('./goalsIpc');
const { registerCourses } = require('./coursesIpc');
const { registerRefs } = require('./refsIpc');
const { registerWorkflows } = require('./workflows/host');
const { registerReminders } = require('./remindersIpc');
const { registerSkills } = require('./skillFiles');
const { localModels } = require('./localModels');
const { registerLocalModels } = require('./localModelsIpc');
const { registerPdfExport } = require('./pdfExport');
const { registerOfficeExport } = require('./officeExport');
const { registerPdfFiles } = require('./pdfFiles');
const { exportCopy, OpenCopies } = require('./plainExit');
const { registerDocumentFiles } = require('./documentFiles');
const { registerCollab } = require('./collabIpc');
const { registerSharedVaultCreation } = require('./sharedVaultCreation');
const { registerSharedVaultJoin } = require('./sharedVaultJoin');
const { SharedAgenda } = require('./sharedAgenda');
const { registerPins } = require('./pins');
const { forgetVault } = require('./recentVaults');
const { registerAttachPicker } = require('./attachChoices');
const { registerNews } = require('./news/newsIpc');
const { hiddenPaths, pruneTree } = require('./hiddenNotes');

/**
 * Register every handler.
 *
 * @param {object} ctx collaborators owned by `main.js`. `getWindow` is a function rather
 *   than the window itself because the window is replaced on macOS reactivation, and a
 *   handler holding the old one would post to a dead renderer.
 * @returns {{stop: () => void}}
 */
function registerIpc({
  vault, kernel = null, keys = Promise.resolve({ status: () => ({}) }), media, index, getWindow, loadState, saveState, rememberVault, pdfText = null,
  vaultOverride, openOverride, configureServing, takeIntent = () => null, showApp = () => {},
}) {
  require('./contentGate').installContentGate(ipcMain, vault);
  require('./originalsIpc').registerOriginals({ipcMain,vault,loadState,saveState,dialog,getWindow,trash:p=>shell.trashItem(p)});
  require('./voiceIpc').registerVoice({ipcMain,app,dialog,getWindow,vault,systemPreferences});
  require('./browser').registerBrowser(getWindow, vault, {
    saveFolder: async () => require('./saveFolders').saveFolder((await loadState()).prefs, 'web'),
    onClip: kernel ? (clip) => kernel.vaultSync.captureBrowserClip(clip) : null,
  });
  require('./saveFolders').registerSaveFolders({ ipcMain, dialog, getWindow, vault });
  const models = localModels(app.getPath('userData'));
  registerLocalModels(models);
  // Plans and reminders shared through shared vaults (sharedAgenda.js); attached once collab is up, below.
  const agenda = new SharedAgenda();
  // Reminders (remindersIpc.js): set here or by the assistant, whose engine reaches them as host calls.
  const reminders = registerReminders({ getWindow, showApp, vault, agenda });
  // Skills (skillFiles.js): SKILL.md folders out of the file tree, read by the engine as a host call.
  const skills = registerSkills({ ipcMain, vault, appDir: path.join(app.getPath('userData'), 'skills'), trash: (abs) => shell.trashItem(abs) });
  const assistantMedia = require('./assistantMedia').createAssistantMedia(app.getPath('userData'));
  const subscription = require('./chatgptPlan').registerChatGPT({ipcMain,app,shell,dialog,getWindow,vault,loadState});
  const claudeSubscription = require('./claudePlan').registerClaude({ipcMain,app,shell,dialog,getWindow,vault,loadState});
  const atlas = require('./atlasIpc').registerAtlas({ ipcMain, vault, dialog, app, getWindow, pdfText, trash: (p) => shell.trashItem(p) }); // plan 02
  const news = registerNews({ ipcMain, vault, index, dialog, getWindow, background: true, saveFolder: async () => require('./saveFolders').saveFolder((await loadState()).prefs, 'news'), userData: app.getPath('userData'), onChanged: () => sendToWindow(getWindow(), 'news:changed') }); // plan 01
  app.once('will-quit', news.stop);
  const kernelHostCalls = kernel
    ? kernel.hostCalls({ onStudioEvent: (evt) => sendToWindow(getWindow(), 'kernel:studio:event', evt) })
    : {};
  const hostCalls = { ...subscription.hostCalls, ...claudeSubscription.hostCalls, ...reminders.hostCalls, ...skills.hostCalls, ...assistantMedia.hostCalls, ...atlas.hostCalls, ...kernelHostCalls };
  const engine = registerEngine({ vault, index, getWindow, loadState, saveState, localModels: models, hostCalls, pdfText, kernel });
  // The assistant's own procedures (procedures.js): what the engine's store holds, asked of the
  // engine that owns it — listing only. Every change to that store is a decision with a name on it,
  // and none of those calls is offered from here yet.
  registerProcedures({ ipcMain, EngineClient, loadState,
    command: state => resolveEngineCommand(state?.prefs), context: engine.procedureContext });
  // The assistant's paperclip: the system file picker for notes and folders (attachChoices.js).
  registerAttachPicker({ vault, getWindow });
  // Scheduled tasks and the histories; `record` hears about every save and file operation.
  const record = registerActivity({ vault, engine, getWindow });
  // Goal plans, their AI, and their reminders (goalsIpc.js).
  const destinationPermission = (abs, options = {}) => collab.service.permission(path.dirname(abs), path.basename(abs), options);
  const goalsHost = registerGoals({ vault, engine, getWindow, showApp, loadState, writePermission: destinationPermission, agenda });
  Object.assign(hostCalls, goalsHost.hostCalls);
  // Courses (coursesIpc.js): lessons, figures and practice, marked here, kept apart from progress.
  const coursesHost = registerCourses({ getWindow, engine, vault, material: (list, owner) => goalsHost.ai.material(list, owner) });
  // References to plans, courses, quick notes, files and web addresses (refsIpc.js).
  registerRefs({ ipcMain, vault, goals: goalsHost.store, courses: coursesHost.store, quickNotes: record.quickNotes });
  // Export to PDF (pdfExport.js): a hidden window typesets the note, the dialog previews the file.
  registerPdfExport({ vault, getWindow, loadState, saveState, writePermission: destinationPermission });
  // Export and print for documents, spreadsheets and presentations (officeExport.js).
  registerOfficeExport({ vault, getWindow, loadState, saveState, writePermission: destinationPermission });
  // The PDF reader (pdfFiles.js): a PDF's bytes, marks written back, the original kept.
  registerPdfFiles({ ipcMain, vault, userData: app.getPath('userData') });
  // The Word reader (docxReader.js): the same, for .docx — edits written back, the original kept.
  registerDocumentFiles({ ipcMain, vault, userData: app.getPath('userData'), kind: 'docx' });
  // The spreadsheet (sheetReader.js) and presentations (deckReader.js): .xlsx, .csv and .slides, the same way.
  for (const kind of ['xlsx', 'csv', 'slides']) registerDocumentFiles({ ipcMain, vault, userData: app.getPath('userData'), kind });
  // Shared vaults (collabIpc.js): live notes, members, invites; synced while Integra runs.
  const collab = registerCollab({ vault, getWindow, configureServing, startLocked: () => keys.then((ring) => { const s = ring.status(); return s.initialised && s.hasPasscode && s.locked; }), host: engine.host, resetAssistant: () => engine.reset() });
  agenda.attach(collab.service, collab.ready);
  // A sync overtook someone's own text in a shared note: the edit history keeps it, so it can be put back.
  collab.service.on('superseded', (e) => record.superseded(e.relPath, e.local, e.current, e.why, vault.isOpen && vault.root === e.root ? capture(vault) : { root: e.root, generation: 0 }));
  require('./vaultAiHost').install({app,ipcMain,dialog,getWindow,loadState,service:collab.service,vault,ready:collab.ready,localModels:models,kernel,subscriptions:{'chatgpt-plan':subscription,'claude-plan':claudeSubscription}}).catch(()=>{});
  const workflows = registerWorkflows({ ipcMain, hostCalls, vault, collab, dataDir: app.getPath('userData'),
    protection: osCredentialProtection(), goals: goalsHost.store, courses: coursesHost.store, consumers: () => ['goals-v1', 'overview-v1'] });
  app.on('will-quit', () => workflows.close().catch(() => {}));
  const sharedFolder = { ipcMain, dialog, documents: app.getPath('documents'), getWindow,
    vault, service: collab.service, open: async (root, recheck) => {
      recheck(); await engine.reset(); recheck(); collab.forgetEditor();
      const opened = await vault.open(root);
      index.clear(); index.warm(); await rememberVault(opened);
      return opened;
    } };
  registerSharedVaultCreation({ ...sharedFolder, clipboard });
  registerSharedVaultJoin(sharedFolder);

  // Settings → Updates (updatesIpc.js): local upgrades, GitHub releases, and the release token.
  const appUpdates = registerUpdatesIpc({ app, dialog, ipcMain, shell, getWindow, engine });

  ipcMain.handle('vault:pick', async () => {
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose a vault folder',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: app.getPath('documents'),   // Electron 43+ would otherwise start in Downloads
    });
    if (result.canceled || !result.filePaths[0]) return null;
    await engine.reset();
    collab.forgetEditor();
    const root = await vault.open(result.filePaths[0]);
    index.clear(); index.warm();
    await rememberVault(root);
    return root;
  });

  ipcMain.handle('vault:open', async (_e, root) => {
    const state = await loadState();
    if (typeof root !== 'string' || !(state.recentVaults || []).includes(root)) throw new Error('Choose this vault in the folder picker first');
    const origin = vault.isOpen ? { root: vault.root, generation: vault.generation } : null;
    const expected = fs.realpathSync.native(root);
    if (!origin || root !== origin.root) {
      const { response } = await dialog.showMessageBox(getWindow(), { type: 'question', buttons: ['Cancel', 'Open vault'], defaultId: 0, cancelId: 0, message: 'Switch to this vault?', detail: expected });
      if (response !== 1) throw new Error('Vault switch cancelled');
      if (origin && (vault.root !== origin.root || vault.generation !== origin.generation)) throw new Error('Vault changed; try again');
      if (fs.realpathSync.native(root) !== expected) throw new Error('Vault folder changed');
    }
    await engine.reset();
    collab.forgetEditor();
    const opened = await vault.open(root);
    // The index is per vault. Carrying entries across a switch would show backlinks from
    // notes that are no longer in scope, which is worse than showing none.
    index.clear(); index.warm();
    await rememberVault(opened);
    return opened;
  });

  /*
   * Backlinks are answered from the index, which re-reads only files whose mtime moved. The
   * first call after a vault opens pays for the whole scan; every later one is a map lookup.
   */
  ipcMain.handle('vault:backlinks', async (_e, relPath) =>
    (vault.isOpen && relPath ? collab.backlinks(index, relPath) : []));

  ipcMain.handle('vault:unresolved', async () => (vault.isOpen ? index.unresolved() : []));

  /*
   * Store a pasted or dropped attachment and hand back the markdown link.
   *
   * The bytes arrive as a Uint8Array over the structured clone; nothing about the filename the
   * clipboard offered is trusted, because the name is derived from a hash of the contents.
   */
  ipcMain.handle('vault:storeMedia', async (_e, bytes, mimeType, notePath) =>
    media.store(bytes, mimeType, notePath));

  /** Everything in `media/`, for the unused-attachment sweep. */
  ipcMain.handle('vault:media', async () => media.list());

  /**
   * Retrieval. Ranked and excerpted in here, so the renderer never opens a file to search.
   */
  ipcMain.handle('vault:search', async (_e, query, limit) => {
    if (!vault.isOpen || !query) return [];
    const hidden = await hiddenPaths(index); // feed sets (hiddenNotes.js); ask for more so the count still holds
    return (await index.search(query, limit && limit + hidden.size)).filter((hit) => !hidden.has(hit.path)).slice(0, limit || undefined);
  });

  /** The property names and values already in use, for the card's suggestions. */
  ipcMain.handle('vault:properties', async () =>
    (vault.isOpen ? index.properties() : { keys: [], values: {} }));

  ipcMain.handle('vault:recent', async () => {
    const state = await loadState();
    // A `--vault` override must not be written into the recent list: a throwaway fixture
    // folder should not become the vault that opens next time.
    return {
      recent: state.recentVaults || [],
      last: vaultOverride || state.lastVault || null,
      openOnStart: openOverride || null,
      // `{type: 'build', purpose}` once, for a vault the launcher made for the assistant to fill.
      intent: takeIntent(),
    };
  });

  /** Off the list only — the folder is untouched. The open vault stays listed. */
  ipcMain.handle('vault:forget', async (_e, root) => {
    if (vault.isOpen && root === capture(vault).root) throw new Error('This vault is open; switch to another one first');
    return forgetVault({ loadState, saveState }, root);
  });

  // Pinned notes (pins.js): own pins and General Pins, kept per vault, following renames and moves.
  const pins = registerPins({ ipcMain, vault, loadState, saveState, shared: collab.generalPins, getWindow });
  // Shared curricula (curricula/): Fixed courses published to the vault or a group, studied privately.
  require('./curricula/register').registerCurricula({ ipcMain, workflows, courses: coursesHost.store, vault, dataDir: app.getPath('userData'), engine, available: coursesHost.available });
  const boards = require('./boards/register').registerBoards({ ipcMain, hostCalls, getWindow, vault, workflows, goals: goalsHost.store, pins, dataDir: app.getPath('userData'), writePermission: destinationPermission, openMaterial: goalsHost.openMaterial, importFile: goalsHost.importFile });
  ipcMain.handle('vault:tree', async () => {
    if (!vault.isOpen) return [];
    const owner = capture(vault);
    const nodes = await collab.tree();
    const hidden = await hiddenPaths(index, nodes, { budgetMs: 80, onLate: () => sendToWindow(getWindow(), 'vault:changed') });
    assertCurrent(vault, owner);
    return pruneTree(nodes, hidden);
  });
  ipcMain.handle('vault:read', async (_e, relPath) => vault.read(relPath));
  /** A save from the editor: the text before is the last the app read or wrote (its snapshot). */
  const saved = (write) => async (_e, relPath, content) => {
    const owner = capture(vault);
    const before = vault.snapshots.get(relPath)?.content;
    const result = await write(relPath, content);
    if (result?.ok ?? true) sendToWindow(getWindow(), 'boards:changed');
    if ((result?.ok ?? true) && before != null) record.edit(relPath, before, content, owner);
    // A save refused because the note changed underneath (a sync, another editor): the typed text is kept in the history.
    if (result?.conflict) record.superseded(relPath, content, result.conflict.diskContent, 'refused', owner);
    return result;
  };
  ipcMain.handle('vault:write', saved((p, c) => vault.write(p, c)));
  ipcMain.handle('vault:writeForce', saved((p, c) => vault.writeForce(p, c)));
  ipcMain.handle('vault:create', async (_e, relPath, content) => {
    const owner = capture(vault);
    const note = await vault.create(relPath, content); record.file('create', { path: relPath }, undefined, owner); return note;
  });
  ipcMain.handle('vault:rename', async (_e, from, to) => {
    const owner = capture(vault);
    await vault.rename(from, to);
    await collab.moved(from, to);
    await pins.moved(from, to);
    await boards.notes.moved(from, to, owner);
    record.file(path.dirname(from) === path.dirname(to) ? 'rename' : 'move', { from, to }, undefined, owner);
  });

  // The file explorer (vaultFiles.js): nothing here overwrites, and deleting stays `trash`.
  ipcMain.handle('vault:mkdir', async (_e, relDir, name) => {
    const owner = capture(vault);
    const made = await files.mkdir(vault, relDir, name); record.file('mkdir', { path: made }, undefined, owner); return made;
  });
  ipcMain.handle('vault:duplicate', async (_e, relPath) => {
    const owner = capture(vault);
    const made = await files.duplicate(vault, relPath); record.file('duplicate', { from: relPath, to: made }, undefined, owner); return made;
  });
  ipcMain.handle('vault:move', async (_e, relPaths, relDir) => {
    const owner = capture(vault);
    const moved = await files.move(vault, relPaths, relDir);
    for (const pair of moved) { await collab.moved(pair.from, pair.to); await pins.moved(pair.from, pair.to); await boards.notes.moved(pair.from, pair.to, owner); record.file('move', pair, undefined, owner); }
    return moved;
  });
  ipcMain.handle('vault:import', async (_e, absPaths, relDir) => {
    const owner = capture(vault);
    const made = await files.importFiles(vault, absPaths, relDir);
    for (const p of made) record.file('import', { path: p }, undefined, owner);
    return made;
  });
  const openCopies = new OpenCopies({ dir: path.join(app.getPath('cache'), 'Integra', 'open'), dialog, getWindow,
    confirm: (file) => confirmExternalOpen(dialog, getWindow(), file), open: async (file) => { const error = await shell.openPath(file); if (error) throw new Error(error); } });
  openCopies.sweep().catch(() => {});
  app.on('will-quit', () => { openCopies.closeAll().catch(() => {}); });
  // A sealed vault has no file to show in Finder: Reveal becomes "Export a copy…", Open uses a temporary plain copy.
  ipcMain.handle('vault:reveal', async (_e, relPath) => {
    if (!vault.sealed) return shell.showItemInFolder(vault.resolve(relPath));
    await exportCopy({ vault, dialog, window: getWindow(), rel: vault.checkPath(relPath) });
  });
  // ⌥-drag a file out of a sealed vault's tree: the one deliberate way plain files leave by drag (plan 06 §5.6).
  ipcMain.handle('vault:dragOut', async (e, relPath) => {
    if (!vault.sealed) return false;
    const rel = vault.checkPath(relPath);
    if ((await vault.stat(rel)).isDirectory) return false;
    const file = await openCopies.stageDrag(vault, rel);
    e.sender.startDrag({ file, icon: nativeImage.createFromPath(path.join(__dirname, '../../assets/brand/logo.png')).resize({ width: 32 }) });
    return true;
  });
  ipcMain.handle('vault:openFinder', async () => {
    const error = await shell.openPath(vault.isOpen ? (vault.sealed ? vault.root : vault.resolve('.')) : app.getPath('documents'));
    if (error) throw new Error(error);
  });
  ipcMain.handle('vault:openExternal', async (_e, relPath) => {
    if (vault.sealed) return openCopies.openCopy(vault, vault.checkPath(relPath));
    const owner = capture(vault), target = vault.resolve(relPath);
    const approved = await confirmExternalOpen(dialog, getWindow(), target);
    assertCurrent(vault, owner);
    if (contained(owner.root, relPath) !== approved) throw new Error('File changed');
    const error = await shell.openPath(approved);
    if (error) throw new Error(error);
  });

  ipcMain.handle('vault:trash', async (_e, relPath) => {
    // Trash, never unlink. A notes app that can permanently delete by accident is a notes
    // app that will, and the OS already has the right affordance for this.
    // A note's last text is kept in the history, so it can come back without the Trash.
    const owner = capture(vault);
    const permission = vault.assertWritable(relPath, { tree: true, metadata: true });
    const text = /\.(md|markdown|txt)$/i.test(relPath) ? await vault.read(relPath).then((n) => n.content, () => undefined) : undefined;
    assertCurrent(vault, owner);
    vault.assertWritable(relPath, { tree: true, metadata: true, policyHash: permission.policyHash });
    await vault.trash(relPath, (abs) => shell.trashItem(abs));
    await pins.removed(relPath);
    await boards.notes.removed(relPath, owner);
    record.file('trash', { path: relPath }, text, owner);
  });

  // --- IPC: preferences ------------------------------------------------------------------

  ipcMain.handle('prefs:get', async () => (await loadState()).prefs || {});
  ipcMain.handle('prefs:set', async (_e, prefs) => {
    const state = await loadState();
    state.prefs = { ...(state.prefs || {}), ...uiPreferences(prefs) };
    await saveState(state);
    const appearance = Object.fromEntries(['theme', 'palette', 'density', 'fonts', 'logo', 'treeStyle'].map(key => [key, state.prefs[key]]));
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('prefs:appearance', appearance);
    return state.prefs;
  });

  return {
    /** Shared vaults, for the launcher's Create, Join and invite codes. */
    collab,
    /** The newsfeed's thumbnails, for the `integra-news:` protocol. */
    newsThumbs: news.thumbs,
    /** On quit: the assistant's engine and anything it is waiting on. */
    suspendEditor: () => { engine.reset(); record.stop(); },
    stop: () => { appUpdates.quitting(); engine.reset(); record.stop(); reminders.stop(); },
    /** For the launcher, before any vault window: the Settings window's operations, and a
        session to build a new vault in. */
    assistant: { credentials: engine.credentials, settings: engine.settings, providerModels: engine.providerModels, verifier: engine.verifier, apple: engine.apple,
      request: engine.request, subscribe: engine.subscribe, reset: engine.reset, get generation() { return engine.generation; } },
  };
}

module.exports = { registerIpc };
