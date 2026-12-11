'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerOriginals } = require('../src/main/originalsIpc');

async function rig(t, response) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orig-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'Notes');
  await fs.mkdir(root);
  await fs.mkdir(`${root} (unencrypted originals)`);
  const handlers = {}; let state = {}; const trashed = [];
  registerOriginals({
    ipcMain: { handle: (c, f) => { handlers[c] = f; } }, vault: { isOpen: true, root },
    loadState: async () => state, saveState: async (s) => { state = s; },
    dialog: { showMessageBox: async () => ({ response }) }, getWindow: () => null, trash: async (p) => { trashed.push(p); },
  });
  return { root, handlers, trashed, state: () => state };
}

test('the banner is open until the originals are answered; Keep is remembered and removes nothing', async (t) => {
  const r = await rig(t, 1);
  assert.deepEqual(await r.handlers['vault:originals'](), { beside: true });
  assert.deepEqual(await r.handlers['vault:originalsDecide'](), { beside: false });
  assert.deepEqual(r.state().keptOriginals, [r.root]);
  assert.deepEqual(r.trashed, []);
  assert.deepEqual(await r.handlers['vault:originals'](), { beside: false });
});

test('Move to Trash hands the originals folder to the trash; Not now changes nothing', async (t) => {
  const later = await rig(t, 2);
  assert.deepEqual(await later.handlers['vault:originalsDecide'](), { beside: true });
  assert.deepEqual([later.trashed, later.state()], [[], {}]);
  const gone = await rig(t, 0);
  await gone.handlers['vault:originalsDecide']();
  assert.deepEqual(gone.trashed, [`${gone.root} (unencrypted originals)`]);
});

test('with no originals beside the vault there is nothing to decide', async (t) => {
  const r = await rig(t, 0);
  await fs.rmdir(`${r.root} (unencrypted originals)`);
  assert.deepEqual(await r.handlers['vault:originals'](), { beside: false });
});
