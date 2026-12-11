'use strict';
// The call renderer cannot read vault files, run tools, or access application credentials.
const { contextBridge, ipcRenderer } = require('electron');
const listen = (name, fn) => { const h = (_event, value) => fn(value); ipcRenderer.on(name, h); return () => ipcRenderer.off(name, h); };
contextBridge.exposeInMainWorld('call', {
  context: () => ipcRenderer.invoke('calls:context'),
  join: limit => ipcRenderer.invoke('calls:join', limit),
  leave: () => ipcRenderer.invoke('calls:leave'),
  publish: (kind, data) => ipcRenderer.invoke('calls:publish', kind, data),
  watch: (ids, screen) => ipcRenderer.invoke('calls:watch', ids, screen),
  screen: active => ipcRenderer.invoke('calls:screen', active),
  sources: () => ipcRenderer.invoke('calls:sources'),
  selectSource: id => ipcRenderer.invoke('calls:selectSource', id),
  consumed: () => ipcRenderer.invoke('calls:consumed'),
  onStatus: fn => listen('calls:status', fn),
  onMedia: fn => listen('calls:media', fn),
  onProblem: fn => listen('calls:problem', fn),
});
