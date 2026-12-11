/*
 * The outline.
 *
 * Most of these are about what is *not* a heading. `#` is a common character — in code, in
 * tags, in frontmatter — and an outline that lists them is worse than no outline, because
 * the wrong entries sit between the right ones.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headings } from '../src/renderer/js/outline.js';

const texts = (t) => headings(t).map((h) => h.text);

test('hashes give the level, and the line is 1-based', () => {
  const found = headings('# One\n\ntext\n\n## Two\n\n### Three');
  assert.deepEqual(found.map((h) => [h.level, h.text, h.line]), [
    [1, 'One', 1], [2, 'Two', 5], [3, 'Three', 7],
  ]);
});

test('closing hashes are decoration', () => {
  assert.deepEqual(texts('## Balanced ##'), ['Balanced']);
});

test('a hash without a space is not a heading', () => {
  // `#method` is a tag, and every tag at the start of a line would otherwise become an entry.
  assert.deepEqual(texts('#method is a tag\n\n# But this is'), ['But this is']);
});

test('headings inside a code fence are not headings', () => {
  assert.deepEqual(texts('# Real\n\n```\n# a comment\n```\n\n## Also real'), ['Real', 'Also real']);
});

test('a fence closes only on its own marker', () => {
  assert.deepEqual(texts('~~~\n```\n# hidden\n~~~\n# visible'), ['visible']);
});

test('frontmatter is skipped entirely', () => {
  // `title: x` is not a heading, and the closing `---` would otherwise underline it into one.
  const found = headings('---\ntitle: Not a heading\ntags:\n  - x\n---\n\n# The heading');
  assert.deepEqual(found.map((h) => h.text), ['The heading']);
});

test('a `---` further down is a rule, and underlines the line above it', () => {
  const found = headings('Some title\n---\n\ntext');
  assert.deepEqual(found, [{ level: 2, text: 'Some title', line: 1 }]);
});

test('setext underlines give h1 and h2', () => {
  assert.deepEqual(headings('Big\n===\n\nSmaller\n---').map((h) => [h.level, h.text]), [
    [1, 'Big'], [2, 'Smaller'],
  ]);
});

test('a rule after a blank line underlines nothing', () => {
  assert.deepEqual(texts('text\n\n---\n\nmore'), []);
});

test('an empty heading is not offered as a place to jump to', () => {
  assert.deepEqual(texts('#\n## \n# Real'), ['Real']);
});

test('a note with no headings has an empty outline', () => {
  assert.deepEqual(headings('just prose\n\nand more'), []);
});
