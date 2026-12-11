'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { GoalStore } = require('../src/main/goals/store');
const share = require('../src/main/goals/share');

test('a cold plan request waits for the main page to finish loading and for confirmation', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-cold-plan-'));
  // The import keeps writing after the assertions below pass, so a bare recursive rm can lose the
  // race and fail the teardown with ENOTEMPTY (measured once, under a full suite running beside a
  // second suite on this Mac). Node retries exactly that class of error when asked to.
  t.after(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const store = new GoalStore(path.join(directory, 'goals'));
  const file = path.join(directory, 'Cold.integraplan');
  await fs.writeFile(file, share.encode({ format: 'integra.plan', version: 1,
    plan: { title: 'Cold import', goals: [{ title: 'Read', kind: 'task' }] }, files: [] }));
  let loading = true, shown = false, approve;
  const app = new EventEmitter();
  app.whenReady = async () => {}; app.requestSingleInstanceLock = () => true;
  const contents = new EventEmitter();
  contents.isLoading = () => loading; contents.isDestroyed = () => false; contents.send = () => {};
  const window = { webContents: contents, isDestroyed: () => false, show() {}, focus() {} };
  const electron = { app, ipcMain: { handle() {} }, shell: {}, dialog: {
    showMessageBox: async () => { shown = true; return new Promise(resolve => { approve = resolve; }); },
  } };
  const original = Module._load;
  let registerSharing;
  try {
    Module._load = function(request, ...args) {
      if (request === 'electron') return electron;
      if (request === './goals/community') return { community: () => ({ recognise: async () => null }) };
      return original.call(this, request, ...args);
    };
    ({ registerSharing } = require('../src/main/goalsShareIpc'));
  } finally { Module._load = original; }
  const sharing = registerSharing({ store, vault: { isOpen: false }, getWindow: () => window,
    showApp() {}, loadState: async () => ({}), changed() {}, writePermission() {} });
  app.emit('browser-window-created', {}, window);
  app.emit('open-file', { preventDefault() {} }, file);
  await sharing.drain(); // takeFocus can arrive before did-finish-load.
  assert.equal(shown, false); assert.deepEqual(await store.list(), []);
  contents.emit('did-finish-load'); // Electron can still report isLoading() during this event.
  await sharing.drain();
  assert.equal(shown, false);
  loading = false; contents.emit('did-stop-loading');
  const deadline = Date.now() + 3000;
  while (!shown && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(shown, true, 'loading completion drains the queued request');
  assert.deepEqual(await store.list(), [], 'no plan is written before approval');
  approve({ response: 0 });
  while (!(await store.list()).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await store.list())[0]?.title, 'Cold import');
});
