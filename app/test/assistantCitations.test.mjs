import test from 'node:test';
import assert from 'node:assert/strict';
import { citedParts, draftText } from '../src/renderer/js/assistant.js';

const A = 'e' + 'a'.repeat(16), B = 'e' + 'b'.repeat(16), X = 'e' + 'c'.repeat(16);
const sources = [{ id: A, path: 'a.md' }, { id: B, path: 'b.md' }];

test('evidence ids become the numbers of their sources, in source order', () => {
  const { parts } = citedParts(`Meets Thursday [${B}]. In the annex [${A}][${B}].`, sources);
  assert.deepEqual(parts, ['Meets Thursday', { n: 2, id: B }, '. In the annex', { n: 1, id: A }, { n: 2, id: B }, '.']);
});

test('an id with no source is dropped rather than shown raw', () => {
  assert.deepEqual(citedParts(`A claim [${X}].`, sources).parts, ['A claim', '.']);
});

test('a draft hides ids, including one still being written', () => {
  assert.equal(draftText(`Meets Thursday [${A}]. In the ann`), 'Meets Thursday. In the ann');
  assert.equal(draftText('Meets Thursday [e5286d0'), 'Meets Thursday');
  assert.equal(draftText('Meets Thursday ['), 'Meets Thursday');
  assert.equal(draftText('A list [see below]'), 'A list [see below]');
});
