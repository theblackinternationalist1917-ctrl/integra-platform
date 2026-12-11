/*
 * Frontmatter parsing, and the property that matters more than any feature here:
 * **round-tripping must not change bytes it was not asked to change.**
 *
 * The properties card rewrites the YAML in people's files. A parser that normalises quoting,
 * or that turns `date_published: "2025"` into a number, damages every note it touches on the
 * first save — quietly, and in a way that is only noticed much later. Most of what follows
 * tests that nothing happens, which is the point.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, inferType, renderEntry, renderNew, locate, TYPES } from
  '../src/renderer/js/frontmatter.js';

const NOTE = [
  '---',
  'title: "On the succession"',
  'date: 2025-03-01',
  'count: 12',
  'publish: true',
  'cover:',
  'tags:',
  '  - historical-materialism',
  '  - modes-of-production',
  '---',
  '',
  '# Body',
].join('\n');

const entriesOf = (text) => Object.fromEntries(parse(text).entries.map((e) => [e.key, e]));

// --- locating the block ------------------------------------------------------------------

test('a block must open on the very first line', () => {
  assert.equal(locate(['# Title', '---', 'a: 1', '---']), null);
});

test('an unterminated block is not frontmatter', () => {
  assert.equal(parse('---\na: 1\n\n# Body'), null);
});

test('a note with no frontmatter parses to null', () => {
  assert.equal(parse('# Just a note\n\ntext'), null);
});

test('a horizontal rule further down does not close a block early', () => {
  const block = parse('---\na: 1\n---\n\ntext\n\n---\n\nmore');
  assert.equal(block.close, 2);
  assert.equal(block.entries.length, 1);
});

// --- types -------------------------------------------------------------------------------

test('types are inferred from the value', () => {
  const found = entriesOf(NOTE);
  assert.equal(found.title.type, TYPES.TEXT);
  assert.equal(found.date.type, TYPES.DATE);
  assert.equal(found.count.type, TYPES.NUMBER);
  assert.equal(found.publish.type, TYPES.BOOLEAN);
  assert.equal(found.cover.type, TYPES.TEXT);
  assert.equal(found.tags.type, TYPES.LIST);
});

test('a quoted number is text, not a number', () => {
  // `"2025"` as a year is a label. Reading it as 2025 is what makes it get written back
  // unquoted, which is a change nobody asked for.
  assert.equal(inferType('"2025"', false), TYPES.TEXT);
  assert.equal(inferType('2025', false), TYPES.NUMBER);
});

test('a quoted boolean is text', () => {
  assert.equal(inferType('"true"', false), TYPES.TEXT);
  assert.equal(inferType('true', false), TYPES.BOOLEAN);
});

test('a quoted date is still a date', () => {
  // Unlike a number, quoting a date does not change what it means to anyone.
  assert.equal(inferType('"2025-03-01"', false), TYPES.DATE);
});

// --- values ------------------------------------------------------------------------------

test('quotes are stripped from the parsed value', () => {
  assert.equal(entriesOf(NOTE).title.value, 'On the succession');
});

test('a list becomes its items', () => {
  assert.deepEqual(entriesOf(NOTE).tags.value, ['historical-materialism', 'modes-of-production']);
});

test('an empty value parses as empty text, not as missing', () => {
  assert.equal(entriesOf(NOTE).cover.value, '');
});

test('entries carry the lines they occupy', () => {
  const found = entriesOf(NOTE);
  assert.deepEqual([found.title.from, found.title.to], [1, 1]);
  // The key line plus both items — which is what makes rewriting a list a single splice.
  assert.deepEqual([found.tags.from, found.tags.to], [6, 8]);
});

// --- round-tripping ----------------------------------------------------------------------

test('rewriting a value to itself reproduces the line exactly', () => {
  const lines = NOTE.split('\n');
  for (const entry of parse(NOTE).entries) {
    const rendered = renderEntry(entry, entry.value);
    assert.deepEqual(
      rendered,
      lines.slice(entry.from, entry.to + 1),
      `${entry.key} did not survive a round trip`,
    );
  }
});

test('a value that was quoted stays quoted after an edit', () => {
  const found = entriesOf(NOTE);
  assert.deepEqual(renderEntry(found.title, 'Another title'), ['title: "Another title"']);
});

test('a value that was bare stays bare when it safely can', () => {
  const found = entriesOf(NOTE);
  assert.deepEqual(renderEntry(found.count, 3), ['count: 3']);
});

test('text that would parse as something else gets quoted', () => {
  const entry = { key: 'note', type: TYPES.TEXT, raw: '' };
  assert.deepEqual(renderEntry(entry, 'true'), ['note: "true"']);
  assert.deepEqual(renderEntry(entry, '2025-01-01'), ['note: "2025-01-01"']);
  assert.deepEqual(renderEntry(entry, 'a: b'), ['note: "a: b"']);
  assert.deepEqual(renderEntry(entry, ' padded'), ['note: " padded"']);
});

test('an emptied value leaves the key behind', () => {
  // Deleting the text of a property is not deleting the property; that is a separate button.
  const found = entriesOf(NOTE);
  assert.deepEqual(renderEntry(found.title, ''), ['title:']);
  assert.deepEqual(renderEntry(found.tags, []), ['tags:']);
});

test('a boolean renders unquoted either way', () => {
  const found = entriesOf(NOTE);
  assert.deepEqual(renderEntry(found.publish, false), ['publish: false']);
  assert.deepEqual(renderEntry(found.publish, true), ['publish: true']);
});

test('a new list item is indented to match', () => {
  const found = entriesOf(NOTE);
  assert.deepEqual(renderEntry(found.tags, ['one', 'two']), ['tags:', '  - one', '  - two']);
});

// --- what is not modelled is left alone ---------------------------------------------------

test('comments and blank lines are not entries', () => {
  const text = '---\n# a comment\n\na: 1\n---\n';
  const block = parse(text);
  assert.equal(block.entries.length, 1);
  assert.equal(block.entries[0].key, 'a');
  // Line 3 is `a: 1`; the comment and the blank above it are outside every entry's span, so
  // no edit to `a` can reach them.
  assert.equal(block.entries[0].from, 3);
});

test('a nested map is not mistaken for a list', () => {
  // Nested structure is beyond this parser. It must read as an empty scalar and be left
  // alone, not be silently flattened into items.
  const block = parse('---\nauthor:\n  name: X\n  url: Y\n---\n');
  assert.equal(block.entries[0].type, TYPES.TEXT);
  assert.equal(block.entries[0].to, 1, 'the indented lines must stay outside the entry');
});

test('a new property is a bare key', () => {
  assert.deepEqual(renderNew('status'), ['status:']);
  assert.deepEqual(renderNew('done', TYPES.BOOLEAN), ['done: false']);
});
