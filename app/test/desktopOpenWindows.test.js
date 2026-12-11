'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { installDesktopOpen, requests } = require('../src/main/desktopOpen');

function fakeApp({ lock = true, packaged = true } = {}) {
  const app = new EventEmitter();
  app.isPackaged = packaged;
  app.requestSingleInstanceLock = () => lock;
  app.whenReady = () => Promise.resolve();
  return app;
}

test('Windows argv carries invites and plan files; flags and other files are ignored', () => {
  const here = path.resolve('somewhere');
  assert.deepEqual(requests(['--flag', 'integra://join/abc', 'Plan.integraplan', 'note.md'], here), [
    { kind: 'invite', value: 'integra://join/abc' },
    { kind: 'plan', value: path.join(here, 'Plan.integraplan') },
  ]);
});

test('on Windows a second launch hands over its plan, or brings the app forward', async () => {
  const app = fakeApp();
  const open = installDesktopOpen(app, { platform: 'win32', argv: ['Integra.exe', 'integra://join/first'], cwd: '/' });
  assert.equal(open.primary, true);
  const invites = [], plans = []; let focused = 0;
  open.onInvite(v => invites.push(v)); open.onPlan(v => plans.push(v)); open.onFocus(() => focused++);
  await new Promise(setImmediate);
  assert.deepEqual(invites, ['integra://join/first']);
  app.emit('second-instance', {}, ['Integra.exe', '/plans/Run.integraplan'], '/');
  app.emit('second-instance', {}, ['Integra.exe'], '/');
  assert.deepEqual(plans, [path.resolve('/plans/Run.integraplan')]);
  assert.equal(focused, 1);
});

test('without the single-instance lock the launch is not primary; macOS never asks for it', () => {
  assert.equal(installDesktopOpen(fakeApp({ lock: false }), { platform: 'win32', argv: [] }).primary, false);
  const mac = fakeApp({ lock: false });
  assert.equal(installDesktopOpen(mac, { platform: 'darwin', argv: [] }).primary, true);
});
