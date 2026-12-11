import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summary } from '../src/renderer/js/communityAccess.js';

const state = { people: [
  { id: 'a', name: 'Ana', administrator: true, you: true },
  { id: 'b', name: 'Ben' }, { id: 'c', name: 'Cy' },
] };

test('the summary always counts the creator and administrators', () => {
  assert.equal(summary(state, new Set(), new Set()), '1 person can read, 1 person can write.');
});

test('the summary counts named people and groups', () => {
  const text = summary(state, new Set(['person:b', 'group:g1']), new Set(['person:c', 'group:g2']));
  assert.equal(text, '3 people and 2 groups can read, 2 people and 1 group can write.');
});
