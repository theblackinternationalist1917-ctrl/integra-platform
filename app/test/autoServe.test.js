'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { install } = require('../src/main/autoServe');

function fixture({ vaults = {}, chosen = false, prefs = {}, available = true, packaged = true } = {}) {
  const service = Object.assign(new EventEmitter(), { registry: { read: async () => ({ vaults, openAtLoginChosen: chosen }), setOpenAtLogin: async (on) => { state.login = on; state.chosen = true; chosen = true; } } });
  const state = { prefs: { ...prefs }, login: null, notices: [], loginCalls: 0, chosen };
  const serving = { status: () => ({ available }), configure: async (on) => { state.prefs.peerServing = on; } };
  const run = install({ app: { isPackaged: packaged }, collab: { service, ready: Promise.resolve() }, serving, loadState: async () => ({ prefs: state.prefs }),
    notify: (text) => state.notices.push(text), atLogin: async () => { state.loginCalls++; } });
  return { state, run, service };
}

test('with no shared vault nothing is turned on', async () => {
  const { state, run } = fixture();
  await run();
  assert.equal(state.prefs.peerServing, undefined);
  assert.equal(state.login, null);
});

test('the first shared vault turns on background sync and opening at login, and says so', async () => {
  const { state, run } = fixture({ vaults: { a: {} } });
  await run();
  assert.equal(state.prefs.peerServing, true);
  assert.equal(state.login, true);
  assert.equal(state.notices.length, 1);
  assert.match(state.notices[0], /keep syncing when windows close and open at login/);
  await run();
  assert.equal(state.notices.length, 1, 'once');
});

test('a choice the person already made is not overridden', async () => {
  const { state, run } = fixture({ vaults: { a: {} }, chosen: true, prefs: { peerServing: false } });
  await run();
  assert.equal(state.prefs.peerServing, false);
  assert.equal(state.loginCalls, 0);
  assert.equal(state.notices.length, 0);
});

test('an unpackaged build and a computer with no tray are left alone', async () => {
  const { state, run } = fixture({ vaults: { a: {} }, packaged: false, available: false });
  await run();
  assert.equal(state.prefs.peerServing, undefined);
  assert.equal(state.loginCalls, 0);
});
