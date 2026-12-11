'use strict';
/* Plan 06 stage 2: the office exports read a sealed vault's pictures and documents through Vault, and save the copy where asked. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

async function setup(t, sealed) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-office-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'v'), out = path.join(base, 'out.docx');
  const vault = new Vault();
  if (sealed) { await vault.openSealed(await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) }), root); }
  else { await fs.mkdir(root); await vault.open(root); }
  t.after(() => vault.close());
  await vault.writeBytes('Files/pic.png', Buffer.from('PNGDATA'));
  await vault.writeBytes('Files/Report.docx', Buffer.from('DOCXDATA'));
  const handlers = new Map(), filename = path.join(__dirname, '../src/main/officeExport.js'), module = { exports: {} };
  vm.runInNewContext(fsSync.readFileSync(filename, 'utf8'), { module, process, Buffer, setTimeout, clearTimeout, __dirname: path.dirname(filename),
    require: (name) => name === 'electron' ? { app: { getPath: () => base }, BrowserWindow: class {}, session: {}, ipcMain: { handle: (n, fn) => handlers.set(n, fn) },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: out }) } }
      : require(name.startsWith('.') ? path.resolve(path.dirname(filename), name) : name) }, { filename });
  module.exports.registerOfficeExport({ vault, getWindow: () => ({}), loadState: async () => ({}), saveState: async () => {}, writePermission: () => ({ allowed: true, policyHash: null }) });
  return { handlers, out };
}

for (const sealed of [false, true]) {
  test(`office pictures and saved copies come through the vault (${sealed ? 'sealed' : 'plain'})`, async (t) => {
    const { handlers, out } = await setup(t, sealed);
    assert.equal(Buffer.from(await handlers.get('office:picture')(null, 'Files/pic.png')).toString(), 'PNGDATA');
    assert.equal(await handlers.get('office:picture')(null, 'Files/Report.docx'), null);
    assert.equal(await handlers.get('office:picture')(null, '../escape.png'), null);
    const saved = await handlers.get('office:save')(null, 'Files/Report.docx', 'docx', null);
    assert.equal(saved.name, 'out.docx');
    assert.equal(await fs.readFile(out, 'utf8'), 'DOCXDATA');
  });
}
