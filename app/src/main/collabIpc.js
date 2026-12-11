'use strict';
/*
 * Shared vaults, as the window sees them (collab/service.js does the work).
 *
 * Every channel is `collab:*` and registered through `ipcMain.handle`, so the hardened
 * sender check (ipcSecurity.js) applies: only the main page may call them. Live editing
 * uses `invoke` too, never `send`, which would bypass that check. The renderer never sees a
 * key: it gets the note's document state and sends edits to the note it opened, nothing else.
 * An invite link holds the vault key, so it goes from here straight to the clipboard.
 *
 * Arguments are checked here as untrusted, like every other handler's.
 */
const { app, clipboard, dialog, ipcMain, Menu, shell } = require('electron');
const path = require('node:path');
const Y = require('yjs');
const { encodeAwarenessUpdate, removeAwarenessStates } = require('y-protocols/awareness');
const { CollabService, COLORS } = require('./collab/service');
const { networkFromEnv } = require('./collab/swarm');
const { cleanPath, kindOf, pathKey } = require('./collab/paths');
const keys = require('./collab/keys');
const { sharedScope } = require('./collab/scope');
const { osCredentialProtection } = require('./credentialProtection');
const { sendToWindow } = require('./windowEvents');
const { registerPermissionIpc } = require('./collabPermissionsIpc');
const { registerRecoveryIpc } = require('./collabRecoveryIpc');
const { registerContinuityIpc } = require('./collabContinuityIpc');
const { registerChatIpc } = require('./collabChatIpc');
const { registerCommentsIpc } = require('./collabCommentsIpc');
const { registerGroupsIpc } = require('./collabGroupsIpc');
const { sharedPins } = require('./collabPins');
const setAside = require('./collab/setAside');
const { externalWriteGuard } = require('./externalWriteGuard');
const fs = require('node:fs/promises');
const { registerCalls } = require('./callIpc');

/** Marks changes that came from this computer's editor, so they are not echoed back to it. */
const RENDERER = Object.freeze({ renderer: true });
const DOC_ID = /^[0-9a-f]{32}$/;
const MAX_UPDATE = 8 * 1024 * 1024;
const MAX_AWARENESS = 64 * 1024;

const bytes = (value, max) => {
  if (!(value instanceof Uint8Array) || value.byteLength > max) throw new Error('Invalid shared-vault message');
  return value;
};

function registerCollab({ vault, getWindow, host, configureServing, resetAssistant = async () => {}, startLocked = null }) {
  const service = new CollabService({
    dataDir: path.join(app.getPath('userData'), 'collab'),
    protection: osCredentialProtection(),
    trash: (abs) => shell.trashItem(abs),
    network: networkFromEnv(),
  });
  let startupError = null;
  // A passcode launch starts locked: the shared vaults come up as relays, never readable first (collab/serviceLock.js).
  const begin = (locked) => { service.contentLocked = Boolean(locked); return service.start(); };
  const ready = (startLocked ? Promise.resolve().then(startLocked).catch(() => false).then(begin) : begin(false)).catch((error) => { startupError = error; console.error(`[collab] ${error.message}`); });
  vault.readPermission = () => require('./collab/contentAccess').forRoot(service, vault.realRoot || vault.root);
  vault.writePermission = (relPath, options = {}) => service.permission(vault.root, relPath, options);
  registerContinuityIpc({ ipcMain, service, ready, dialog, getWindow });
  let openSequence = 0;
  let openDoc = null; // { id, docId } — the one note the window is editing live
  const editorClients = new Map(); // vaultId -> awareness clients this window introduced
  const wired = new WeakSet();
  const rememberOpen = registerRecoveryIpc({ ipcMain, service, maxBytes: MAX_UPDATE });

  /** The window's vault, if it is a shared vault running on this computer. */
  async function current() {
    if (!vault.isOpen) return null;
    await ready;
    const id = await service.forRoot(vault.root);
    const shared = id && service.live(id);
    return shared ? { id, shared } : null;
  }

  const showing = shared => vault.isOpen && (vault.root === shared.root || vault.realRoot === shared.root);
  const calls = registerCalls({ ipcMain, current, service });
  // The open vault's chat (collabChatIpc.js).
  const wireChat = registerChatIpc({ ipcMain, service, current, getWindow, showing, vault });
  // Comments on its notes (collabCommentsIpc.js).
  const wireComments = registerCommentsIpc({ ipcMain, current, getWindow, showing, service });
  // Its groups, and the keys that keep each group's chat readable (collabGroupsIpc.js).
  const wireGroups = registerGroupsIpc({ ipcMain, current, dialog, getWindow });
  // Group invite codes, contact codes and direct spaces (collabCodesIpc.js).
  require('./collabCodesIpc').registerCodesIpc({ ipcMain, service, current });
  // Its General Pins, which every member sees (collabPins.js; the window reaches them through pins.js).
  const generalPins = sharedPins({ service, current, getWindow, showing });

  function wire(id, shared) {
    if (wired.has(shared)) return;
    wired.add(shared);
    wireChat(shared);
    wireComments(shared);
    wireGroups(shared);
    generalPins.wire(shared);
    shared.on('doc', (docId, update, origin) => {
      if (showing(shared)) sendToWindow(getWindow(), 'boards:changed');
      if (origin !== RENDERER && openDoc?.id === id && openDoc.docId === docId && openDoc.policyHash === shared.permissions.hash) sendToWindow(getWindow(), 'collab:remote', docId, update);
    });
    // The files it is not sharing changed: the Share panel says which, and why.
    shared.on('notShared', () => { if (showing(shared)) sendToWindow(getWindow(), 'collab:changed'); });
    shared.on('awareness', (update, origin) => {
      if (origin !== RENDERER && showing(shared)) sendToWindow(getWindow(), 'collab:awareness', update);
    });
    shared.on('permission', () => {
      if (openDoc?.id === id) { rememberOpen(openDoc); shared.docs.unpin(openDoc.docId); openDoc = null; }
      if (showing(shared)) {
        openSequence++;
        sendToWindow(getWindow(), 'collab:reset');
        sendToWindow(getWindow(), 'collab:changed');
      }
    });
  }

  service.on('changed', (id) => {
    const shared = service.live(id);
    if (shared) wire(id, shared);
    sendToWindow(getWindow(), 'collab:changed');
    updateDock();
  });

  function updateDock() {
    const count = service.open.size;
    app.dock?.setMenu(Menu.buildFromTemplate(count
      ? [{ label: `Sharing ${count} vault${count === 1 ? '' : 's'} while Integra is open`, enabled: false }]
      : []));
  }

  registerPermissionIpc({ ipcMain, dialog, vault, getWindow, service, current, ready });

  /** What the window shows: your name, and the open vault's members and connection. */
  ipcMain.handle('collab:state', async () => {
    const root = vault.root, generation = vault.generation;
    await ready;
    const id = vault.isOpen ? await service.forRoot(root) : null;
    const { alias, face, openAtLogin } = await service.registry.read();
    const live = id && service.open.get(id);
    const status = id ? await service.status(id) : null;
    if (vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; refresh its permissions');
    return {
      alias, face, openAtLogin, open: vault.isOpen, root: vault.isOpen ? root : null,
      vault: status,
      color: live ? keys.colorIndex(live.device.publicKey, COLORS) : null,
    };
  });

  /** Open a note live: its document state, and everyone already present in the vault. */
  ipcMain.handle('collab:open', async (_e, relPath) => {
    const sequence = ++openSequence, root = vault.root, generation = vault.generation;
    const latest = () => sequence === openSequence && vault.isOpen && vault.root === root && vault.generation === generation;
    const cur = await current();
    const rel = cleanPath(relPath);
    if (!cur || !latest() || !rel || kindOf(rel) !== 'text' || !cur.shared.permissions.ready || cur.shared.permissions.busy) return null;
    const policyHash = cur.shared.permissions.hash;
    const samePolicy = () => latest() && cur.shared.permissions.ready && !cur.shared.permissions.busy && cur.shared.permissions.hash === policyHash;
    await cur.shared.bridge.ensure(rel);
    if (!samePolicy()) return null;
    const fileId = cur.shared.docs.byPath(cur.shared.bridge.layout()).get(pathKey(rel));
    // Its history lost here and not yet sent back (bridgeHistory.js): edited as a plain file meanwhile.
    if (!fileId || cur.shared.store?.lost?.has(fileId)) return null;
    await require('./collab/localDrafts').replayDrafts(cur.shared, fileId);
    if (!samePolicy()) return null;
    const doc = await cur.shared.docs.text(fileId);
    if (!samePolicy()) return null;
    if (openDoc) { rememberOpen(openDoc); service.live(openDoc.id)?.docs.unpin(openDoc.docId); }
    cur.shared.docs.pin(fileId);
    openDoc = { id: cur.id, docId: fileId, requestId: sequence, policyHash, path: rel, writable: service.permission(root, rel).allowed === true };
    rememberOpen(openDoc);
    const present = [...cur.shared.awareness.getStates().keys()].filter((c) => c !== cur.shared.awareness.clientID);
    return {
      docId: fileId, requestId: sequence, policyHash, writable: openDoc.writable,
      update: Y.encodeStateAsUpdate(doc), stateVector: Y.encodeStateVector(doc),
      awareness: present.length ? encodeAwarenessUpdate(cur.shared.awareness, present) : null,
    };
  });

  ipcMain.handle('collab:update', async (_e, docId, update, requestId) => {
    if (!openDoc || docId !== openDoc.docId || !DOC_ID.test(docId) || requestId !== openDoc.requestId) throw new Error('That note is not open live');
    const shared = service.live(openDoc.id);
    const doc = shared && shared.docs.loaded(docId);
    if (!doc) throw new Error('That note is not open live');
    if (!shared.permissions.ready || openDoc.policyHash !== shared.permissions.hash) throw new Error('Shared-vault permissions changed; reopen the note');
    shared.assertPaths([openDoc.path]);
    await shared.applyLocal(docId, bytes(update, MAX_UPDATE), RENDERER);
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('The shared note is still missing update dependencies');
    return { saved: true, stateVector: Y.encodeStateVector(doc) };
  });

  ipcMain.handle('collab:close', async (_e, docId, requestId) => {
    if (!openDoc || docId !== openDoc.docId || (requestId !== undefined && requestId !== openDoc.requestId)) return;
    openSequence++;
    rememberOpen(openDoc);
    service.live(openDoc.id)?.docs.unpin(openDoc.docId);
    openDoc = null;
  });

  /** This window's presence (name, colour, cursor), out to the members. */
  ipcMain.handle('collab:awareness', async (_e, update) => {
    const cur = await current();
    if (!cur) return;
    const before = new Set(cur.shared.awareness.getStates().keys());
    cur.shared.applyAwareness(bytes(update, MAX_AWARENESS), RENDERER);
    const mine = editorClients.get(cur.id) || new Set();
    for (const client of cur.shared.awareness.getStates().keys()) if (!before.has(client)) mine.add(client);
    editorClients.set(cur.id, mine);
  });

  /** A new invite code (the creator, an administrator, or any member when the vault allows it), onto the clipboard; the window learns only that it is there. */
  ipcMain.handle('collab:invite', async () => {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    clipboard.writeText(await service.invite(cur.id));
    return { copied: true };
  });

  ipcMain.handle('collab:setAlias', async (_e, alias) => service.setAlias(alias));
  /** Your picture, made small in the window (faces.js; '' takes it away). */
  ipcMain.handle('collab:setFace', async (_e, face) => {
    if (typeof face !== 'string') throw new Error('Invalid picture');
    return service.setFace(face);
  });

  /** A copy of an edit the vault kept aside (setAside.js), saved where the person chooses. */
  ipcMain.handle('collab:saveSetAside', async (_e, id) => {
    const cur = await current();
    if (!cur) throw new Error('Open the shared vault first');
    const { bytes, name } = await setAside.read({ dataDir: service.dataDir, id: cur.id }, String(id));
    const ext = path.extname(name), stem = path.basename(name, ext);
    const result = await dialog.showSaveDialog(getWindow(), { title: 'Save a copy of the kept edit',
      defaultPath: path.join(app.getPath('documents'), `${stem} (kept edit)${ext}`), properties: ['createDirectory', 'showOverwriteConfirmation'] });
    if (result.canceled || !result.filePath) return null;
    const writable = externalWriteGuard((abs, o) => service.permission(path.dirname(abs), path.basename(abs), o), result.filePath, { create: true, metadata: true });
    writable();
    await fs.writeFile(result.filePath, bytes);
    shell.showItemInFolder(result.filePath);
    return { name: path.basename(result.filePath) };
  });

  ipcMain.handle('collab:resume', async () => {
    const root = vault.root, generation = vault.generation;
    await ready;
    const id = vault.isOpen ? await service.forRoot(root) : null;
    if (!id || vault.root !== root || vault.generation !== generation) throw new Error('Open the shared vault first');
    if ((await service.status(id))?.restartRequired) {
      // Both native providers cache a refused Keychain read. A fresh process is required
      // to show its access prompt again; repeating reads here cannot reset either cache.
      const args = process.argv.slice(1), at = args.indexOf('--vault');
      if (at >= 0) args.splice(at, 2);
      app.relaunch({ args: [...args, '--vault', root] });
      app.quit();
      return { restarting: true };
    }
    await service.resume(id);
    return { resumed: true };
  });

  /** Resync now (Share panel): reconnect the open vault and catch up, for a member who has not been removed. */
  ipcMain.handle('collab:resync', async () => {
    const root = vault.root;
    await ready;
    const id = vault.isOpen ? await service.forRoot(root) : null;
    if (!id || vault.root !== root) throw new Error('Open the shared vault first');
    await service.resync(id);
    return { resynced: true };
  });

  ipcMain.handle('collab:setOpenAtLogin', async (_e, on) => {
    if (typeof on !== 'boolean') throw new Error('Invalid setting');
    if(on)await configureServing(true);
    await require('./desktopStartup').configureAtLogin(app,on);
    await service.registry.setOpenAtLogin(on);
    return on;
  });

  /** Make the open vault shared: a native confirmation says what that exposes first. */
  ipcMain.handle('collab:share', async (_e, alias) => {
    if (!vault.isOpen) throw new Error('Open a vault first');
    const root = vault.root;
    const notes = await countCarried(vault);
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Cancel', 'Share vault'], defaultId: 0, cancelId: 0,
      message: `Share “${path.basename(root)}”?`,
      detail: `${notes} file${notes === 1 ? '' : 's'} (notes, documents, images, audio and video) will be copied to everyone you invite, and they can edit them. Anyone with the invite code can join. Each member's computer connects directly to the others, so members can see each other's IP address.`,
    });
    if (response !== 1) throw new Error('Sharing cancelled');
    if (vault.root !== root) throw new Error('Vault changed; try again');
    await ready;
    const { invite } = await service.createShared({ root, name: path.basename(root), alias });
    clipboard.writeText(invite);
    // Other people write these notes now: a session in full access goes back to the sandbox, so its
    // edits are reviewed again rather than written as they are made.
    await resetAssistant();
    return { copied: true };
  });

  /** Remove a member (creator only): confirmed natively, naming who and what it does. */
  ipcMain.handle('collab:remove', async (_e, device) => {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const mine = await service.status(cur.id);
    if (!mine.isCreator && !mine.canManageMembers) throw new Error('Only the person who created this vault, or an administrator they chose, can remove members');
    if (typeof device !== 'string' || !/^[0-9a-f]{64}$/.test(device)) throw new Error('Choose a member');
    const member = cur.shared.members().find((m) => m.device === device);
    if (!member) throw new Error('That member is not in this vault');
    const going = service.sameInvite(cur.id, device);
    const names = [...new Set(going.map((m) => m.alias))];
    const devices = going.length > 1
      ? `\n\n${going.length} devices joined with ${member.alias}’s invite code (${names.join(', ')}); all of them are removed.`
      : '';
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Cancel', `Remove ${member.alias}`], defaultId: 0, cancelId: 0,
      message: `Remove ${member.alias} from this vault?`,
      detail: `${member.alias} keeps the notes already on their computer but gets nothing new, and their changes stop arriving. Everyone else moves to a new key automatically. Old invite codes stop working; copy a new one to invite people again.${devices}`,
    });
    if (response !== 1) throw new Error('Remove cancelled');
    return service.remove(cur.id, device);
  });

  ipcMain.handle('collab:leave', async () => {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    // Before it asks: is anyone here to take this Mac's latest notes and plans (collab/handoff.js)?
    const keepers = service.keepersOnline(cur.id);
    const handing = keepers ? '' : ' No one who keeps this vault (its creator and administrators) is online right now, so your latest changes may not reach them first.';
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Cancel', 'Leave vault'], defaultId: 0, cancelId: 0,
      message: 'Leave this shared vault?',
      detail: (cur.shared.permissions.isCreator
        ? 'You created this vault, and leaving ends that for good: this computer forgets the creator key, so no one — you included — can invite anyone new or manage members again. The notes stay in this folder, and the vault’s plans and other shared data are kept in a “left” folder next to the app’s data, but they stop syncing. Other members keep the vault. To come back you would need an invite from one of them, as an ordinary member.'
        : 'The notes stay in this folder as an ordinary vault. This computer stops syncing them and forgets the vault’s key; the vault’s plans and other shared data are kept in a “left” folder next to the app’s data. To come back you would need a new invite.') + handing,
    });
    if (response !== 1) throw new Error('Leave cancelled');
    forgetEditor();
    await service.handoff(cur.id); // the creator and administrators take our latest notes and plans first
    await service.leave(cur.id);
  });

  /** A window that closed or left the vault: its presence goes with it. */
  function forgetEditor() {
    openSequence++;
    for (const [id, clients] of editorClients) {
      const shared = service.live(id);
      if (shared && clients.size) removeAwarenessStates(shared.awareness, [...clients], 'local');
    }
    editorClients.clear();
    if (openDoc) { rememberOpen(openDoc); service.live(openDoc.id)?.docs.unpin(openDoc.docId); }
    openDoc = null;
  }
  app.on('browser-window-created', (_e, window) => window.on('closed', forgetEditor));

  // Accepted assistant edits merge into a live note instead of overwriting it.
  host.live = {
    /** Whether the open vault is shared, running or paused: other people write its notes (engineIpc.js). */
    shared: async () => {
      if (!vault.isOpen) return false;
      await ready;
      return Boolean(startupError) || sharedScope(vault.root, service.registry);
    },
    /** Whether this person may read the note: folder access (areas.js). Every assistant host call asks, via VaultHost.safe. */
    readable: async (name) => { const cur = await current(); return !cur || require('./collab/areaAccess').gateFor(cur.shared).canRead(cur.shared.device.publicKey.toString('hex'), cleanPath(name) || String(name)); },
    handles: async (name) => {
      const cur = await current();
      const rel = cleanPath(name);
      return Boolean(cur && rel && kindOf(rel) === 'text' && cur.shared.docs.byPath(cur.shared.bridge.layout()).has(pathKey(rel)));
    },
    merge: async (name, base, next) => {
      const cur = await current(), rel = cleanPath(name);
      if (!cur || !rel) throw new Error('This shared note is no longer available');
      cur.shared.assertPaths([rel]);
      return cur.shared.bridge.applyEdit(rel, base, next).then(r => r.content);
    },
  };

  require('./collabShutdown').installShutdown({ app, dialog, service, calls });

  return {
    service,
    generalPins,
    ...require('./collabLinkPaths')({vault,current}),
    /** Settles once every registered shared vault has been brought up (or paused). */
    ready,
    forgetEditor,
    /** The window renamed or moved files: in a shared vault they keep their ids. */
    async moved(from, to) {
      const cur = await current();
      if (cur) await cur.shared.bridge.moved(from, to);
    },
  };
}

async function countCarried(vault) {
  let count = 0;
  const walk = (nodes) => { for (const n of nodes) { if (n.kind === 'dir') walk(n.children); else if (kindOf(n.path)) count += 1; } };
  walk(await vault.tree());
  return count;
}

module.exports = { registerCollab, RENDERER };
