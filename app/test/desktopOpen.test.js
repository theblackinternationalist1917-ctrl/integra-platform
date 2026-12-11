'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installDesktopOpen, requests } = require('../src/main/desktopOpen');

test('Linux queues cold and second-instance requests until their confirmation flows register', async () => {
  const app = new EventEmitter(); let release;
  app.requestSingleInstanceLock = () => true;
  app.whenReady = () => new Promise(resolve => { release = resolve; });
  const opening = installDesktopOpen(app, { platform: 'linux', argv: ['/opt/Integra/integra', 'integra://join/example', 'cold.integraplan'], cwd: path.resolve('/tmp/start') });
  const invites = [], plans = [];
  opening.onInvite(value => invites.push(value));
  app.emit('second-instance', {}, ['integra', pathToFileURL(path.resolve('/tmp/running plan.integraplan')).href], '/tmp/other');
  assert.deepEqual(invites, []); release(); await Promise.resolve();
  assert.deepEqual(invites, ['integra://join/example']);
  opening.onPlan(value => plans.push(value));
  assert.deepEqual(plans, [path.resolve('/tmp/start/cold.integraplan'), path.resolve('/tmp/running plan.integraplan')]);
  assert.equal(installDesktopOpen(app), opening);
});

test('a secondary instance cannot start request handlers; ordinary documents are ignored', () => {
  const app = new EventEmitter(); app.requestSingleInstanceLock = () => false;
  app.whenReady = () => { throw new Error('Secondary must exit'); };
  assert.equal(installDesktopOpen(app, { platform: 'linux' }).primary, false);
  assert.deepEqual(requests(['--vault', 'note.md', 'https://example.com', 'integra://join/' + 'a'.repeat(600)], '/tmp'), []);
});

test('reopening restores an existing hidden or minimized window instead of opening another launcher', () => {
  const { installPlatformApp } = require('../src/main/desktopOpen');
  for (const minimized of [false, true]) {
    const app = new EventEmitter(), calls = [];
    const focus = installPlatformApp(app, { platform: 'darwin' });
    const window = { isDestroyed: () => false, isVisible: () => false, isMinimized: () => minimized,
      restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus') };
    focus.bringForward({ getAllWindows: () => [window] }, () => calls.push('fallback'));
    assert.deepEqual(calls, minimized ? ['restore', 'show', 'focus'] : ['show', 'focus']);
  }
});

test('reopening creates a launcher only when no usable window remains', () => {
  const { installPlatformApp } = require('../src/main/desktopOpen');
  const app = new EventEmitter(); let created = 0;
  const focus = installPlatformApp(app, { platform: 'darwin' });
  focus.bringForward({ getAllWindows: () => [{ isDestroyed: () => true }] }, () => created++);
  assert.equal(created, 1);
});
