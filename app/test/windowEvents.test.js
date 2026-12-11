'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendToWindow } = require('../src/main/windowEvents');
test('late engine and vault callbacks ignore destroyed windows and renderers', () => {
  assert.equal(sendToWindow(null, 'assistant:event'), false);
  assert.equal(sendToWindow({ isDestroyed: () => true }, 'assistant:event'), false);
  assert.equal(sendToWindow({ isDestroyed: () => false, webContents: { isDestroyed: () => true } }, 'vault:changed'), false);
  let sent;
  const window = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (...args) => { sent = args; } } };
  assert.equal(sendToWindow(window, 'assistant:event', { type: 'done' }), true);
  assert.deepEqual(sent, ['assistant:event', { type: 'done' }]);
});
