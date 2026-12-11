'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function fixture({ writePermission = () => ({ allowed: true, policyHash: null }) } = {}) {
  const handlers = new Map(), windows = [];
  const vault = { isOpen: true, root: '/A', generation: 1, resolve: p => path.join(vault.root, p), checkPath: p => p };
  let beforePrint = null, beforeSave = null, saveResult = { canceled: true };
  class Window {
    constructor() { this.root = vault.root; windows.push(this); this.destroyed = false;
      this.webContents = { setWindowOpenHandler() {}, on() {}, executeJavaScript: async () => true,
        printToPDF: async () => { await beforePrint?.(); return Buffer.from(this.root); } };
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    async loadFile() {}
  }
  const module = { exports: {} }, filename = path.join(__dirname, '../src/main/pdfExport.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, process, Buffer, setTimeout, clearTimeout, __dirname: path.dirname(filename),
    require: name => name === 'electron' ? { app: { getLocaleCountryCode: () => 'US', getPath: () => '/tmp' },
      BrowserWindow: Window, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, shell: {},
      dialog: { showSaveDialog: async () => { await beforeSave?.(); return saveResult; } } }
      : require(name.startsWith('.') ? path.resolve(path.dirname(filename), name) : name),
  }, { filename });
  module.exports.registerPdfExport({ vault, getWindow: () => ({}), loadState: async () => ({}), saveState: async () => {}, writePermission });
  return { handlers, vault, windows, onPrint: fn => { beforePrint = fn; }, onSave: fn => { beforeSave = fn; }, saveTo: file => { saveResult = { canceled: false, filePath: file }; } };
}
test('identical note paths across vaults and reopen generations never reuse old PDF bytes', async () => {
  const h = fixture(), preview = () => h.handlers.get('pdf:preview')(null, 'Note.md', {});
  assert.equal((await preview()).toString(), '/A');
  h.vault.root = '/B'; h.vault.generation++;
  assert.equal((await preview()).toString(), '/B');
  h.vault.root = '/A'; h.vault.generation++;
  assert.equal((await preview()).toString(), '/A'); assert.equal(h.windows.length, 3);
});
test('vault switches during printing or save dialogs discard the in-flight PDF', async () => {
  const h = fixture(); h.onPrint(async () => { h.vault.root = '/B'; h.vault.generation++; });
  await assert.rejects(h.handlers.get('pdf:preview')(null, 'Note.md', {}), /Vault changed/);
  assert.equal(h.windows[0].destroyed, true);
  h.onPrint(null); h.onSave(async () => { h.vault.root = '/A'; h.vault.generation++; });
  await assert.rejects(h.handlers.get('pdf:save')(null, 'Note.md', {}), /Vault changed/);
});

test('PDF native Save As cannot overwrite another locked shared vault', async () => {
  let checked = null;
  const h = fixture({ writePermission: file => { checked = file; return { allowed: false, reason: 'The shared vault is locked' }; } });
  h.saveTo('/another/shared/Report.pdf');
  await assert.rejects(h.handlers.get('pdf:save')(null, 'Note.md', {}), /locked/);
  assert.equal(checked, '/another/shared/Report.pdf');
});
