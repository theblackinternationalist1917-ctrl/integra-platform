'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isLockKey, idleLongEnough, normalise } = require('../src/main/appLock');

test('the lock key is ctrl+cmd+L on a Mac and ctrl+alt+L elsewhere, and nothing else', () => {
  const key = (o) => ({ type: 'keyDown', key: 'l', control: true, ...o });
  assert.equal(isLockKey(key({ meta: true }), 'darwin'), true);
  assert.equal(isLockKey(key({ meta: true, shift: true }), 'darwin'), false);
  assert.equal(isLockKey(key({}), 'darwin'), false);
  assert.equal(isLockKey(key({ alt: true }), 'linux'), true);
  assert.equal(isLockKey({ ...key({ meta: true }), type: 'keyUp' }, 'darwin'), false);
  assert.equal(isLockKey({ ...key({ meta: true }), key: 'k' }, 'darwin'), false);
});

test('auto-lock counts minutes only for the timed choices, and unknown values read as off', () => {
  assert.equal(idleLongEnough('5', 299), false);
  assert.equal(idleLongEnough('5', 300), true);
  assert.equal(idleLongEnough('sleep', 99999), false);
  assert.equal(idleLongEnough('off', 99999), false);
  assert.deepEqual(['15', 15, 'nope', undefined, 'sleep'].map(normalise), ['15', '15', 'off', 'off', 'sleep']);
});
