'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// attachChoices.js registers an IPC handler; classify itself needs nothing from Electron.
const load = Module._load;
Module._load = (request, ...rest) => (request === 'electron' ? { dialog: {}, ipcMain: {} } : load(request, ...rest));
const { classify } = require('../src/main/attachChoices');
Module._load = load;

function vault(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'integra-attach-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'Vault');
  for (const [name, text] of Object.entries({ 'Notes/A.md': 'a', 'Notes/Deep/B.markdown': 'b', 'Paper.pdf': '%PDF', '.obsidian/x.md': 'x' })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  fs.writeFileSync(path.join(base, 'Elsewhere.md'), 'e');
  return { base, root };
}

test('notes and folders in the vault come back as vault paths', (t) => {
  const { root } = vault(t);
  const out = classify(root, [path.join(root, 'Notes/A.md'), path.join(root, 'Notes/Deep'), path.join(root, 'Notes/Deep/B.markdown')]);
  assert.deepEqual(out, { items: [
    { path: 'Notes/A.md', folder: false }, { path: 'Notes/Deep', folder: true }, { path: 'Notes/Deep/B.markdown', folder: false },
  ], outside: 0, other: 0 });
});

test('files from elsewhere, the vault itself and what the assistant cannot read are counted, not attached', (t) => {
  const { base, root } = vault(t);
  const out = classify(root, [path.join(base, 'Elsewhere.md'), root,
    path.join(root, '.obsidian/x.md'), path.join(root, 'gone.md')]);
  assert.deepEqual(out, { items: [], outside: 2, other: 2 });
});

test('a link inside the vault to a note outside it counts as outside', (t) => {
  const { base, root } = vault(t);
  fs.symlinkSync(path.join(base, 'Elsewhere.md'), path.join(root, 'Link.md'));
  assert.deepEqual(classify(root, [path.join(root, 'Link.md')]), { items: [], outside: 1, other: 0 });
});


test('PDF documents can be attached through the system picker', t => {
  const { root } = vault(t);
  assert.deepEqual(classify(root, [path.join(root, 'Paper.pdf')]),
    { items: [{ path: 'Paper.pdf', folder: false }], outside: 0, other: 0 });
});
