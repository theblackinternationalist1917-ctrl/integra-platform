import test from 'node:test';
import assert from 'node:assert/strict';
import { warningHeading } from '../src/renderer/js/assistant.js';

// Full access writes as it goes, so the verifier's doubt is part of the record of a write that has
// happened. Wording it as a question would ask for an answer the person cannot give.

test('a change still waiting for an answer is asked about', () => {
  assert.equal(warningHeading(false), 'Check before accepting:');
  assert.equal(warningHeading(undefined), 'Check before accepting:');
  assert.equal(warningHeading(0), 'Check before accepting:');
});

test('a change that was written anyway says so', () => {
  assert.equal(warningHeading(true), 'Written anyway — the verifier could not account for this:');
  assert.equal(warningHeading('applied'), 'Written anyway — the verifier could not account for this:');
});
