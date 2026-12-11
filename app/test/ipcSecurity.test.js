'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installIpcSecurity, allowed } = require('../src/main/ipcSecurity');
const url = name => pathToFileURL(path.join(__dirname, '../src/renderer', name)).href;
function fixture(page = 'index.html') {
  const callbacks = new Map(); let calls = 0;
  const sender = { mainFrame: { url: url(page) }, getURL() { return this.mainFrame.url; }, isDestroyed: () => false };
  const win = { isDestroyed: () => false };
  const ipc = { handle: (name, callback) => callbacks.set(name, callback) };
  installIpcSecurity(ipc, { fromWebContents: s => s === sender ? win : null });
  for (const channel of ['vault:read', 'vault:tree', 'vault:write', 'assistant:mode', 'launcher:open', 'models:list']) ipc.handle(channel, () => ++calls);
  return { callbacks, sender, win, event: { sender, senderFrame: sender.mainFrame }, calls: () => calls };
}
test('wrong page, subframe, detached window and destroyed senders cannot invoke registered IPC', () => {
  for (const change of [h => { h.sender.mainFrame.url = url('index.html') + '?fake'; },
    h => { h.event.senderFrame = { url: url('index.html') }; }, h => { h.event.sender = {}; },
    h => { h.win.isDestroyed = () => true; }, h => { h.sender.isDestroyed = () => true; }, h => { h.event.senderFrame = null; }]) {
    const h = fixture(); change(h); assert.throws(() => h.callbacks.get('vault:read')(h.event), /Unauthorized/); assert.equal(h.calls(), 0);
  }
});
test('main, launcher and print get only their allowed IPC surfaces', () => {
  const main = fixture(); assert.equal(main.callbacks.get('vault:write')(main.event), 1);
  assert.throws(() => main.callbacks.get('launcher:open')(main.event), /Unauthorized/);
  const print = fixture('print.html'); assert.equal(print.callbacks.get('vault:read')(print.event), 1);
  assert.equal(print.callbacks.get('vault:tree')(print.event), 2);
  for (const name of ['vault:write', 'assistant:mode', 'models:list', 'launcher:open']) assert.throws(() => print.callbacks.get(name)(print.event), /Unauthorized/);
  const launch = fixture('launch.html'); assert.equal(launch.callbacks.get('launcher:open')(launch.event), 1);
  assert.equal(launch.callbacks.get('models:list')(launch.event), 2);
  assert.throws(() => launch.callbacks.get('vault:read')(launch.event), /Unauthorized/);
});

test('copy actions retain sanitized clipboard write permission without clipboard read or subframe access', () => {
  const { installPermissionSecurity } = require('../src/main/ipcSecurity');
  const contents = { isDestroyed: () => false, getURL: () => url('index.html') }, window = { isDestroyed: () => false };
  let check, request;
  installPermissionSecurity({ setPermissionCheckHandler: fn => { check = fn; }, setPermissionRequestHandler: fn => { request = fn; } }, { fromWebContents: c => c === contents ? window : null });
  const details = { isMainFrame: true, requestingUrl: url('index.html') };
  assert.equal(check(contents, 'clipboard-sanitized-write', 'file://', details), true);
  for (const permission of ['clipboard-read', 'media', 'geolocation', 'notifications', 'usb', 'loopback-network']) assert.equal(check(contents, permission, 'file://', details), false);
  assert.equal(check(contents, 'clipboard-sanitized-write', 'file://', { ...details, isMainFrame: false }), false);
  assert.equal(check(contents, 'clipboard-sanitized-write', 'file://', { ...details, requestingUrl: url('print.html') }), false);
  let granted; request(contents, 'clipboard-read', value => { granted = value; }, details); assert.equal(granted, false);
});

test('shared-vault channels stay scoped to their main or launcher page', () => {
  const { allowed } = require('../src/main/ipcSecurity');
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const page = (name) => pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', name)).href;
  for (const channel of ['collab:open', 'collab:update', 'collab:awareness', 'collab:invite', 'collab:share', 'collab:leave', 'collab:remove', 'collab:join', 'collab:inspectInvite']) {
    assert.equal(allowed(channel, page('index.html')), true, channel);
    assert.equal(allowed(channel, page('launch.html')), false, `${channel} from the launcher`);
    assert.equal(allowed(channel, page('print.html')), false, `${channel} from print`);
  }
  for (const channel of ['launcher:join', 'launcher:inspectInvite', 'launcher:pendingInvite', 'launcher:alias']) {
    assert.equal(allowed(channel, page('launch.html')), true, channel);
    assert.equal(allowed(channel, page('index.html')), false, `${channel} from the main page`);
  }
});

test('the isolated call page has no vault, assistant or launcher IPC authority', () => {
  for (const channel of ['vault:read', 'vault:write', 'assistant:mode', 'models:list', 'collab:invite', 'launcher:open', 'calls:open']) {
    assert.equal(allowed(channel, url('call.html')), false, channel);
  }
  for (const channel of ['calls:join', 'calls:publish', 'calls:sources', 'calls:leave']) {
    assert.equal(allowed(channel, url('call.html')), true, channel);
    assert.equal(allowed(channel, url('index.html')), false, channel);
  }
});
