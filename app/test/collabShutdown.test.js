'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { installShutdown } = require('../src/main/collabShutdown');
test('quit waits for lifecycle work even before a vault is registered, and repeated quits cannot bypass it', async () => {
  const app = new EventEmitter(), exits = []; app.exit = code => exits.push(code);
  let release, closes = 0, stopped = 0, prevented = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const service = { open: new Map(), close: () => { closes++; return pending; } };
  installShutdown({ app, dialog: {}, service, calls: { stop() { stopped++; } } });
  app.emit('will-quit', { preventDefault() { prevented++; } });
  app.emit('will-quit', { preventDefault() { prevented++; } });
  await new Promise(setImmediate);
  assert.deepEqual(exits, []); assert.equal(closes, 1); assert.equal(prevented, 2); assert.equal(stopped, 2);
  release(); await new Promise(setImmediate); assert.deepEqual(exits, [0]);
});
test('shutdown errors are reported and never become a successful exit', async t => {
  t.mock.method(console, 'error', () => {});
  const app = new EventEmitter(), exits = [], messages = []; app.exit = code => exits.push(code);
  installShutdown({ app, service: { close: async () => { throw new Error('disk unavailable'); } }, calls: { stop() {} },
    dialog: { async showMessageBox(message) { messages.push(message); } } });
  app.emit('will-quit', { preventDefault() {} }); await new Promise(setImmediate);
  assert.deepEqual(exits, [1]); assert.equal(messages.length, 1);
});
