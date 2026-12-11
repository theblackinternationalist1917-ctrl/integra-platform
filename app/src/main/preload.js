'use strict';
/**
 * This file is the security boundary. The renderer has no `require`, no `fs`, no
 * `child_process` and no Node globals — it has exactly the functions below, each of which
 * lands in a main-process handler that validates its own arguments. Adding a capability here is a deliberate act.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const MEDIA_DIR = 'media';
const listen = (channel, fn) => {
  const handler = () => fn();
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
};
const listenWith = (channel, fn) => {
  const handler = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
};
const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const invokeMap = (prefix, names) =>
  Object.fromEntries(names.map((name) => [name, invoke(`${prefix}:${name}`)]));
const invokePairs = (prefix, pairs) =>
  Object.fromEntries(pairs.map(([name, channel]) => [name, invoke(`${prefix}:${channel}`)]));
const droppedPaths = (files) => [...files].map((f) => webUtils.getPathForFile(f)).filter(Boolean);

const flushers = new Set();
ipcRenderer.on('app:flush', async (_e, id) => {
  const results = await Promise.allSettled([...flushers].map((fn) => Promise.resolve().then(fn)));
  const failure = results.find((result) => result.status === 'rejected');
  ipcRenderer.invoke('app:flushed', id, {
    ok: !failure,
    error: failure ? String(failure.reason?.message || failure.reason) : '',
  }).catch(() => {});
});

const DOC_OPS = ['read', 'stat', 'write', 'create', 'original', 'revert'];
const documentChannels = Object.fromEntries(
  ['docxFile', 'xlsxFile', 'csvFile', 'slidesFile'].map((ch) => [ch, invokeMap(ch, DOC_OPS)]),
);

contextBridge.exposeInMainWorld('integra', {
  desktopModules: JSON.parse(process.argv.find(arg => arg.startsWith('--integra-modules='))?.slice('--integra-modules='.length) ?? '[]'),
  modules: invokeMap('modules', ['list', 'create', 'read', 'setEnabled']),
  plugins: {
    ...invokeMap('plugins', ['list', 'setEnabled', 'rescan']),
    invoke: (id, channel, ...args) => ipcRenderer.invoke('plugins:invoke', id, channel, args),
    onEvent: (fn) => listenWith('plugins:event', fn),
  },
  networks: {
    ...invokeMap('networks', [
      'open', 'create', 'invite', 'remove', 'leave', 'leaveWorkspace', 'linkVault', 'joinVault',
      'reconnect', 'admin', 'configure', 'readDocument', 'editDocument', 'cover', 'preview', 'previewFile',
      'addToVault', 'pdfAsset', 'list', 'state', 'join', 'save', 'upload', 'export', 'feature',
      'activate', 'openWorkspace', 'registerDrag', 'prepareDrop', 'publishFromVault',
    ]),
    onChanged: (fn) => listen('networks:changed', fn),
    onWorkspaceOpened: (fn) => listenWith('networks:workspaceOpened', fn),
  },
  vaultAI: invokeMap('vault-ai', ['status', 'configure', 'request']),
  keys: invokeMap('keys', [
    'status', 'setup', 'unlock', 'unlockWithRecovery', 'lock', 'autoLock', 'setPasscode', 'regenerateRecovery',
  ]),
  originals: {
    status: invoke('vault:originals'),
    decide: invoke('vault:originalsDecide'),
  },
  serving: invokeMap('serving', ['status', 'configure']),
  voice: invokeMap('voice', ['authorize', 'release', 'status', 'configure', 'transcribe', 'cancel']),
  browser: {
    ...invokeMap('browser', ['show', 'go', 'action']),
    onState: (fn) => listenWith('browser:state', fn),
    onToggle: (fn) => listen('browser:toggle', fn),
  },
  workflows: invokeMap('workflows', ['inspect', 'apply', 'declareCompletion', 'capabilities']),
  boards: {
    ...invokeMap('boards', [
      'list', 'inspect', 'create', 'apply', 'complete', 'overview', 'notes', 'source',
      'export', 'import', 'material', 'archive', 'coordinate', 'groups', 'activate', 'pickMaterials',
    ]),
    dropMaterials: (input, files) => ipcRenderer.invoke('boards:dropMaterials', input, droppedPaths(files)),
    onChanged: (fn) => listen('boards:changed', fn),
  },
  calls: { open: invoke('calls:open') },
  packages: {
    ...invokeMap('packages', ['export', 'pick', 'open', 'import']),
    onOpened: (fn) => listenWith('packages:opened', fn),
  },
  atlas: {
    ...invokeMap('atlas', [
      'list', 'open', 'create', 'edit', 'saveManifest', 'addLayer', 'basemap', 'glyph',
      'pickImport', 'importPreview', 'importCommit', 'annotate', 'exportLayer', 'exportAtlas',
      'importAtlas', 'decide', 'refresh',
    ]),
    onOpened: (fn) => listenWith('atlas:opened', fn),
    onReview: (fn) => listenWith('atlas:review', fn),
  },
  curricula: invokeMap('curricula', ['list', 'open', 'prepare', 'check', 'step', 'submit', 'publish']),
  news: {
    ...invokeMap('news', [
      'sets', 'createSet', 'discover', 'addSources', 'addPin', 'removeSource', 'setSourceKey',
      'items', 'checkNow', 'refresh', 'markItem', 'importFeeds', 'saveNote', 'sources', 'renameSource',
    ]),
    onChanged: (fn) => listen('news:changed', fn),
  },
  learning: invokeMap('learning', ['view', 'quick', 'lesson', 'practice', 'dispute', 'convert', 'teachWithAI']),
  vault: {
    ...invokeMap('vault', [
      'pick', 'encryptFolder', 'open', 'recent', 'forget', 'tree', 'read', 'write', 'writeForce',
      'create', 'rename', 'backlinks', 'unresolved', 'search', 'properties', 'storeMedia', 'media',
      'trash', 'mkdir', 'duplicate', 'move', 'reveal', 'openFinder', 'dragOut', 'openExternal',
    ]),
    mediaDir: MEDIA_DIR,
    /** Copy files dropped from the OS file manager into `dir`. */
    importDropped: (fileList, dir) => ipcRenderer.invoke('vault:import', droppedPaths(fileList), dir),
    onChanged: (fn) => listen('vault:changed', fn),
  },
  pins: {
    ...invokeMap('pins', ['board', 'bookmarks', 'list', 'edit', 'general', 'nameGeneral']),
    set: (path, on) => ipcRenderer.invoke('pins:set', path, on === true),
    setGeneral: (path, on) => ipcRenderer.invoke('pins:setGeneral', path, on === true),
    onChanged: (fn) => listen('pins:changed', fn),
  },
  prefs: invokeMap('prefs', ['get', 'set', 'pickFolder']),
  /** Settings → Updates: versions, newer releases, and local upgrade. */
  updates: {
    ...invokeMap('updates', ['status', 'check', 'upgrade', 'restart', 'restore']),
    app: {
      ...invokePairs('updates', [
        ['status', 'appStatus'], ['check', 'appCheck'], ['download', 'appDownload'],
        ['install', 'appInstall'], ['setAutomatic', 'appAutomatic'], ['openPage', 'appPage'],
        ['releaseToken', 'releaseToken'],
      ]),
      onChange: (fn) => listenWith('updates:app', fn),
    },
    onProgress: (fn) => listenWith('updates:progress', fn),
  },
  /** The PDF reader: bytes in, marked-up bytes back, kept original, and main-requested text extraction. */
  pdfFile: {
    ...invokeMap('pdfFile', [...DOC_OPS, 'asset']),
    onExtract: (fn) => {
      ipcRenderer.on('pdfFile:extract', async (_e, id, path) => {
        try { await ipcRenderer.invoke('pdfFile:extracted', id, null, await fn(path)); }
        catch (error) { await ipcRenderer.invoke('pdfFile:extracted', id, String(error?.message || error)); }
      });
    },
  },
  /** Word, spreadsheet, CSV, and slide deck file operations (documentFiles.js). */
  ...documentChannels,
  /** Export and print for the office editors (officeExport.js). */
  office: invokeMap('office', ['pdf', 'print', 'save', 'image', 'convert', 'picture']),
  /** Export to PDF (pdfExport.js). */
  pdf: invokeMap('pdf', ['defaults', 'preview', 'save', 'close', 'showSaved', 'openSaved']),
  /** Scheduled tasks (scheduler.js). */
  tasks: {
    ...invokeMap('tasks', ['list', 'preview', 'save', 'remove', 'enable', 'run', 'resume', 'refresh', 'changed', 'runs']),
    onChanged: (fn) => listen('tasks:changed', fn),
  },
  /** Reminders (remindersIpc.js). */
  reminders: {
    ...invokeMap('reminders', ['list', 'sharedVault', 'remove', 'clearShown', 'takeShow']),
    add: (text, at, everyone = false) => ipcRenderer.invoke('reminders:add', text, at, everyone === true),
    onChanged: (fn) => listen('reminders:changed', fn),
    onShow: (fn) => listen('reminders:show', fn),
  },
  /** Goal plans (goalsIpc.js). */
  goals: {
    ...invokeMap('goals', [
      'list', 'save', 'remove', 'available', 'plan', 'draft', 'drafts', 'resumeDraft', 'discardDraft',
      'expand', 'repair', 'sourceCheck', 'problems', 'submit', 'dispute', 'convert', 'takeFocus',
      'vaultRoot', 'sharedVault', 'shareWithVault', 'community', 'communityAdd', 'publish', 'openHub',
      'pickMaterials', 'openMaterial',
    ]),
    exportPlan: invoke('goals:export'),
    importPlan: invoke('goals:import'),
    dropMaterials: (planId, nodeId, fileList) =>
      ipcRenderer.invoke('goals:dropMaterials', planId, nodeId, droppedPaths(fileList)),
    onChanged: (fn) => listen('goals:changed', fn),
    onFocus: (fn) => listenWith('goals:focus', fn),
    onProgress: (fn) => listenWith('goals:progress', fn),
  },
  /** Courses (coursesIpc.js). */
  courses: {
    ...invokeMap('courses', [
      'drafts', 'prepare', 'openDraft', 'saveOutline', 'resumeDraft', 'discardDraft', 'list',
      'open', 'check', 'step', 'submit', 'remove', 'addSample', 'available', 'write', 'full',
      'cut', 'reviseReference', 'approve',
    ]),
    importCourse: invoke('courses:import'),
    exportCourse: invoke('courses:export'),
  },
  refs: invokeMap('refs', ['resolve', 'open', 'search']),
  quickNotes: invokeMap('quickNotes', ['list', 'save', 'remove', 'arrange', 'sort', 'relink']),
  history: {
    ...invokeMap('history', ['list', 'snapshot', 'restore', 'openChat']),
    onChanged: (fn) => listenWith('history:changed', fn),
  },
  // Shared vaults: live notes, permissions, chat, comments, and presence.
  collab: {
    ...invokeMap('collab', [
      'state', 'recoveryState', 'recoveryCapture', 'recoveryChoose', 'recoveryInspect', 'recoveryExport',
      'resume', 'open', 'update', 'recover', 'close', 'awareness', 'invite', 'share', 'create',
      'inspectInvite', 'groupInvite', 'contactCode', 'joinContact', 'directSpaces', 'directChat',
      'directSay', 'access', 'accessSave', 'accessRemove', 'join', 'leave', 'remove', 'setAlias',
      'setFace', 'saveSetAside', 'resync', 'setOpenAtLogin', 'permissions', 'setAdmin', 'setReadOnly',
      'setLocked', 'setMemberPins', 'setInvites', 'setMemberInvites', 'setPower', 'handover',
      'setRecovery', 'recoveryStart', 'recoveryApprove', 'recoveryDeny', 'voice',
      'groups', 'saveGroup', 'deleteGroup', 'startDm', 'ring', 'declineRing', 'comments',
    ]),
    ...invokePairs('collab', [
      ['addComment', 'commentAdd'], ['replyComment', 'commentReply'],
      ['resolveComment', 'commentResolve'], ['removeComment', 'commentRemove'],
    ]),
    chat: (channel = '') => ipcRenderer.invoke('collab:chat', channel),
    say: (text, channel = '') => ipcRenderer.invoke('collab:say', text, channel),
    onRemote: (fn) => listenWith('collab:remote', fn),
    onAwareness: (fn) => listenWith('collab:awareness', fn),
    onChanged: (fn) => listen('collab:changed', fn),
    onRing: (fn) => listenWith('collab:ring', fn),
    onRingEnded: (fn) => listenWith('collab:ringEnded', fn),
    onChat: (fn) => listen('collab:chat', fn),
    onComments: (fn) => listen('collab:comments', fn),
    onPins: (fn) => listen('collab:pins', fn),
    onReset: (fn) => listen('collab:reset', fn),
  },
  assistant: {
    ...invokeMap('assistant', [
      'turn', 'steer', 'pause', 'cancel', 'pickAttachments', 'warm', 'proposal', 'mode', 'approve',
      'buffer', 'undo', 'settings', 'providerModels', 'credentials', 'pdfPage', 'forgetSkills',
      'roles', 'memory', 'saveMemory', 'forgetMemory', 'instructions', 'saveInstruction',
      'forgetInstruction', 'conversationState', 'forgetRule', 'updateRule', 'tasks', 'task',
      'taskStatus', 'extendTask', 'resumeTask', 'cancelTask', 'relocateTasks', 'workflows',
      'workflow', 'checkWorkflow', 'startWorkflow', 'runWorkflow', 'controlWorkflow',
      'newConversation', 'verifier', 'apple',
    ]),
    claudeSubscription: invoke('subscriptions:claude'),
    subscriptions: invoke('subscriptions:action'),
    skills: invokePairs('assistant', [['list', 'skills'], ['save', 'saveSkill'], ['remove', 'removeSkill']]),
    ...invokePairs('procedures', [
      ['procedures', 'list'], ['procedureHistory', 'history'], ['proposeProcedure', 'propose'],
      ['compareProcedure', 'evaluate'], ['adoptProcedure', 'adopt'], ['rejectProcedure', 'reject'],
      ['rollbackProcedure', 'rollback'], ['cancelProcedureComparison', 'cancel'],
    ]),
    models: {
      ...invokeMap('models', ['list', 'download', 'cancel', 'remove', 'import']),
      onProgress: (fn) => listenWith('models:progress', fn),
    },
    onEvent: (fn) => listenWith('assistant:event', fn),
  },
  /** Clean-slate unified Kernel bridge (Fractal Mesh, WorkspaceGraph FTS5, CapGate, Studio, Commons, Multi-LoRA). */
  kernel: {
    status: invoke('kernel:status'),
    scope: invokeMap('kernel:scope', ['get', 'set']),
    vaultSync: invoke('kernel:vault:sync'),
    browserClip: invoke('kernel:browser:clip'),
    lease: invokeMap('kernel:lease', ['mint', 'grantDomain', 'grantMesh']),
    graph: invokeMap('kernel:graph', ['browse', 'search', 'read']),
    studio: {
      ...invokeMap('kernel:studio', ['emit', 'diagnostic', 'diagnostics', 'export', 'promote']),
      onEvent: (fn) => listenWith('kernel:studio:event', fn),
    },
    network: invokeMap('kernel:network', ['createScope', 'publish', 'inbox']),
    commons: invokeMap('kernel:commons', ['search', 'install', 'seeds', 'addSeed', 'removeSeed', 'syncSeeds', 'importFile', 'exportFile']),
    collective: invokeMap('kernel:collective', ['status', 'peers', 'dispatch', 'publishLora', 'listLoras']),
    models: invokeMap('kernel:models', ['register', 'registerAdapter']),
  },
  /** Closing or quitting (closeFlush.js): each `fn` writes its pending saves; main closes once all settle. */
  app: {
    onFlush: (fn) => { flushers.add(fn); return () => flushers.delete(fn); },
  },
  platform: process.platform,
});
