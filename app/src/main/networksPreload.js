'use strict';
// The independent Networks window never receives the solo-vault or assistant bridge.
const { contextBridge, ipcRenderer } = require('electron');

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
const invokeMap = (prefix, names) =>
  Object.fromEntries(names.map((name) => [name, (...args) => ipcRenderer.invoke(`${prefix}:${name}`, ...args)]));

const flushers = new Set();
ipcRenderer.on('app:flush', async (_event, id) => {
  const results = await Promise.allSettled([...flushers].map((fn) => Promise.resolve().then(fn)));
  const failure = results.find((result) => result.status === 'rejected');
  await ipcRenderer.invoke('app:flushed', id, {
    ok: !failure,
    error: failure ? String(failure.reason?.message || failure.reason) : '',
  });
});

contextBridge.exposeInMainWorld('integra', {
  platform: process.platform,
  prefs: {
    get: () => ipcRenderer.invoke('networks:appearance'),
    onChanged: (fn) => listenWith('prefs:appearance', fn),
  },
  app: {
    onFlush: (fn) => { flushers.add(fn); return () => flushers.delete(fn); },
  },
  networks: {
    ...invokeMap('networks', [
      'readDocument', 'editDocument', 'cover', 'preview', 'previewFile', 'addToVault', 'pdfAsset',
      'open', 'list', 'create', 'join', 'state', 'invite', 'configure', 'save', 'remove', 'upload',
      'export', 'linkVault', 'joinVault', 'leaveWorkspace', 'leave', 'openWorkspace', 'admin',
      'reconnect', 'feature', 'activate', 'prepareDrop',
    ]),
    onChanged: (fn) => listen('networks:changed', fn),
    onSelect: (fn) => listenWith('networks:select', fn),
    onLeft: (fn) => listenWith('networks:left', fn),
  },
});
