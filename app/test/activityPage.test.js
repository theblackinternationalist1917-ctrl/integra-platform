import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageToRestore } from '../src/renderer/js/activity.js';

test('the last tool on screen is what a new session reopens', () => {
  assert.equal(pageToRestore('notes', true), 'notes');
  assert.equal(pageToRestore('schedule', true), 'schedule');
});

test('a tool that needs its context entered first starts at the conversation instead', () => {
  assert.equal(pageToRestore('community', true), null);
});

test('a page whose module never registered restores nothing, not an exception', () => {
  assert.equal(pageToRestore('gone', false), null);
});

test('no remembered tool means the conversation', () => {
  assert.equal(pageToRestore(null, true), null);
  assert.equal(pageToRestore('', true), null);
});
