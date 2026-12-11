/*
 * The vocabulary snapshot.
 *
 * Small, but it sits between an async scan and a synchronous draw, and the failure that
 * matters is a bad answer emptying a good snapshot — suggestions are a convenience, and
 * losing them should never be visible.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as vocabulary from '../src/renderer/js/vocabulary.js';

test('a snapshot is readable synchronously once set', () => {
  vocabulary.set({ keys: ['tags', 'title'], values: { tags: ['history', 'method'] } });
  assert.deepEqual(vocabulary.keys(), ['tags', 'title']);
  assert.deepEqual(vocabulary.valuesFor('tags'), ['history', 'method']);
});

test('values already on the row are not offered again', () => {
  vocabulary.set({ keys: [], values: { tags: ['history', 'method', 'draft'] } });
  assert.deepEqual(vocabulary.valuesFor('tags', ['method']), ['history', 'draft']);
  assert.deepEqual(vocabulary.valuesFor('tags', ['METHOD']), ['history', 'draft'], 'case-insensitively');
});

test('an unknown property has no suggestions rather than throwing', () => {
  vocabulary.set({ keys: [], values: {} });
  assert.deepEqual(vocabulary.valuesFor('nothing-like-this'), []);
});

test('a malformed answer produces an empty snapshot, not a broken one', () => {
  for (const bad of [null, undefined, {}, { keys: 'nope', values: 7 }]) {
    vocabulary.set(bad);
    assert.deepEqual(vocabulary.keys(), []);
    assert.deepEqual(vocabulary.valuesFor('tags'), []);
  }
});

test('a failed refresh leaves the previous snapshot in place', async () => {
  vocabulary.set({ keys: ['tags'], values: { tags: ['history'] } });
  await vocabulary.refresh({ vault: { properties: async () => { throw new Error('gone'); } } });
  assert.deepEqual(vocabulary.keys(), ['tags'], 'the good snapshot survives a bad call');
});
