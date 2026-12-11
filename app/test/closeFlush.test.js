'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const EventEmitter = require('node:events');
function fixture(t, responses = [0]) {
  const app = new EventEmitter(), win = new EventEmitter(), sent = [], dialogs = [];
  let ack, closed = 0, quit = 0;
  win.webContents = { isDestroyed: () => false, send: (channel, id) => sent.push({ channel, id }) };
  win.isDestroyed = () => false; win.close = () => closed++;
  app.quit = () => quit++;
  const electron = { app, ipcMain: { handle: (_name, fn) => { ack = fn; } }, dialog: { showMessageBox: async (_win, options) => { dialogs.push(options); return { response: responses.shift() ?? 0 }; } } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/main/closeFlush'), 'utf8'), {
    module, require: () => electron, setTimeout: (...args) => setTimeout(...args), clearTimeout: id => clearTimeout(id),
  });
  module.exports.registerCloseFlush(); module.exports.installCloseFlush(win);
  return { sent, dialogs, app, ack: result => ack(null, sent.at(-1).id, result),
    close: () => win.listeners('close')[0]({ preventDefault() {} }), closed: () => closed, quit: () => quit };
}
const settle = () => new Promise(setImmediate);

test('successful durable flush permits closing, a failed flush keeps the window open', async t => {
  const r = fixture(t);
  let closing = r.close(); r.ack({ ok: false, error: 'recovery disk full' }); await closing;
  assert.equal(r.closed(), 0); assert.equal(r.dialogs.length, 1); assert.match(r.dialogs[0].detail, /disk full/);
  closing = r.close(); r.ack({ ok: true }); await closing;
  assert.equal(r.closed(), 1);
});

test('a timeout remains unknown and does not discard text', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = fixture(t), closing = r.close();
  t.mock.timers.tick(15000); await closing;
  assert.equal(r.closed(), 0); assert.equal(r.dialogs.length, 1);
});

test('retry gets a fresh receipt and explicit discard is a separate choice', async t => {
  const r = fixture(t, [1]); const closing = r.close();
  r.ack({ ok: false }); await settle();
  assert.equal(r.sent.length, 2); r.ack({ ok: true }); await closing; assert.equal(r.closed(), 1);
  const discard = fixture(t, [2]), discarding = discard.close(); discard.ack({ ok: false }); await discarding;
  assert.equal(discard.closed(), 1);
});

test('keeping a failed quit open does not turn the next window close into Quit', async t => {
  const r = fixture(t); r.app.emit('before-quit');
  const first = r.close(); r.ack({ ok: false }); await first;
  const second = r.close(); r.ack({ ok: true }); await second;
  assert.equal(r.quit(), 0); assert.equal(r.closed(), 1);
});

test('the actual preload reports a rejected save instead of an unconditional success', async () => {
  const listeners = new Map(), calls = []; let api;
  const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: { on: (name, fn) => listeners.set(name, fn), off() {}, invoke: async (...args) => calls.push(args) }, webUtils: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/main/preload'), 'utf8'), { require: () => electron, process: { platform: 'darwin', versions: {} }, console, Promise, Set });
  api.app.onFlush(() => { throw new Error('save failed'); });
  await listeners.get('app:flush')(null, 'request');
  assert.equal(calls[0][0], 'app:flushed'); assert.equal(calls[0][2].ok, false); assert.match(calls[0][2].error, /save failed/);
});

test('all application saves settle before a failure is propagated', async () => {
  const { flushAll } = await import('../src/renderer/js/flushAll.js'); let finish, done = false;
  const saving = flushAll([() => { throw new Error('first failed'); }, () => new Promise(resolve => { finish = () => { done = true; resolve(); }; })]);
  await settle(); assert.equal(done, false); finish(); await assert.rejects(saving, /first failed/); assert.equal(done, true);
});
