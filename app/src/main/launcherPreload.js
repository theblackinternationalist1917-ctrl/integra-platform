'use strict';
/**
 * The launch window's bridge. It can list, choose, create and open vaults, and it has the
 * Settings window's own two operations so Auto can configure the assistant before a vault
 * exists. Nothing here reads a note.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', { networks: () => ipcRenderer.invoke('networks:open'),
  networkMemberships: () => ipcRenderer.invoke('launcher:networks'), networkOpen: id => ipcRenderer.invoke('launcher:networkOpen', id), networkJoin: input => ipcRenderer.invoke('launcher:networkJoin', input), networkLeave: id => ipcRenderer.invoke('launcher:networkLeave', id),
  /** `{vaults: [{root, name, where, last, exists}], platform, place: {path, where},
      assistant: {model, host} | null}` — `assistant` is a provider set up in an earlier session. */
  list: () => ipcRenderer.invoke('launcher:list'),
  /** Take a vault off the list without touching its files. */
  forget: (root) => ipcRenderer.invoke('launcher:forget', root),
  /** A folder chosen in the native dialog, as `{root}`, or null if cancelled. */
  pick: () => ipcRenderer.invoke('launcher:pick'),
  /** A new, empty folder, as `{root}` or `{error}`, or null if cancelled; `mode` 'shared' shares it. */
  create: (mode, alias) => ipcRenderer.invoke('launcher:create', mode, alias),
  /** Shared vaults: what an invite is for, joining it into a new folder, and links clicked elsewhere. */
  inspectInvite: (text) => ipcRenderer.invoke('launcher:inspectInvite', text),
  join: (invite, alias) => ipcRenderer.invoke('launcher:join', invite, alias),
  alias: () => ipcRenderer.invoke('launcher:alias'),
  pendingInvite: () => ipcRenderer.invoke('launcher:pendingInvite'),
  onInvite: (fn) => { const h = () => fn(); ipcRenderer.on('launcher:invite', h); return () => ipcRenderer.off('launcher:invite', h); },
  /** Encryption keys, status only: `op` is status, setup, unlock or unlockWithRecovery (see keysIpc.js). Never returns key bytes. */
  keys: (op, input) => ipcRenderer.invoke('launcher:keys', op, input),
  copyRecovery: (key) => ipcRenderer.invoke('launcher:copyRecovery', key),
  /** Converting a plain folder (launcherConvert.js): what to do on Open, the run itself with progress, pausing, and the originals question. */
  onEncryptFolder: (fn) => { const h = (_e, root) => fn(root); ipcRenderer.on('launcher:encryptFolder', h); return () => ipcRenderer.off('launcher:encryptFolder', h); },
  encryptCheck: (root) => ipcRenderer.invoke('launcher:encryptCheck', root),
  encrypt: (root) => ipcRenderer.invoke('launcher:encrypt', root),
  encryptPause: () => ipcRenderer.invoke('launcher:encryptPause'),
  originals: (root, choice) => ipcRenderer.invoke('launcher:originals', root, choice),
  onEncrypt: (fn) => { const h = (_e, update) => fn(update); ipcRenderer.on('launcher:encryptProgress', h); return () => ipcRenderer.off('launcher:encryptProgress', h); },
  /** Open a vault this window was offered; resolves `{ok}` or `{ok: false, error}`. */
  open: (root) => ipcRenderer.invoke('launcher:open', root),

  /** Auto: where the new vault goes, chosen in a native dialog, as `{path, where}`. */
  place: () => ipcRenderer.invoke('launcher:place'),
  /** Auto's last step: create `place/name`, have the assistant build `purpose` in it, and open
      it once that is done. Resolves `{ok}`, or `{ok: false, error}` with nothing left behind. */
  build: (name, place, purpose, shared) => ipcRenderer.invoke('launcher:build', name, place, purpose, shared),
  /** Stop the build. Nothing is written, and the new folder is removed. */
  stop: () => ipcRenderer.invoke('launcher:stop'),
  /** Build progress: `{type: 'phase'|'drafted'|'created'|'failed', path?, text?}`. */
  onProgress: (fn) => {
    const handler = (_e, update) => fn(update);
    ipcRenderer.on('launcher:progress', handler);
    return () => ipcRenderer.off('launcher:progress', handler);
  },
  /** The same calls the Settings window makes, so the form is shared rather than copied. */
  claudeSubscription: action => ipcRenderer.invoke('subscriptions:claude',action), subscriptions: action => ipcRenderer.invoke('subscriptions:action',action),
  settings: (value) => ipcRenderer.invoke('launcher:settings', value),
  providerModels: () => ipcRenderer.invoke('launcher:providerModels'),
  credentials: (op, args) => ipcRenderer.invoke('launcher:credentials', op, args),
  verifier: (op) => ipcRenderer.invoke('launcher:verifier', op),
  apple: () => ipcRenderer.invoke('launcher:apple'),
  /** Local models (localModels.js): list, download with progress, cancel, remove. */
  models: {
    list: () => ipcRenderer.invoke('models:list'),
    download: (id) => ipcRenderer.invoke('models:download', id),
    cancel: (id) => ipcRenderer.invoke('models:cancel', id),
    remove: (id) => ipcRenderer.invoke('models:remove', id),
    onProgress: (fn) => { const h = (_e, update) => fn(update); ipcRenderer.on('models:progress', h); return () => ipcRenderer.off('models:progress', h); },
  },
});
