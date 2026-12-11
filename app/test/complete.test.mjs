/*
 * Wikilink completion.
 *
 * The source is a function of a context, and the context is small enough to fake — which is
 * the reason the matching and the CodeMirror plumbing are separate functions. What is tested
 * here is when the menu appears, what it offers, and in what order; the tooltip itself is
 * CodeMirror's and is not ours to test.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankNotes, titleOf, wikilinkCompletion } from '../src/renderer/js/complete.js';

const NOTES = [
  { path: 'meetings/weekly-review.md', mtimeMs: 300 },
  { path: 'meetings/monday-standup.md', mtimeMs: 200 },
  { path: 'archive/on-the-succession.md', mtimeMs: 100 },
  { path: 'inbox.md', mtimeMs: 400 },
];

/**
 * A context with just the one method the source calls.
 *
 * `matchBefore` returns the text before the cursor matching a pattern, with its start
 * offset — which is all the source needs to know where the link began.
 */
function fakeContext(lineUpToCursor, explicit = false) {
  return {
    explicit,
    matchBefore(re) {
      const match = new RegExp(`(?:${re.source})$`).exec(lineUpToCursor);
      if (!match) return null;
      return { text: match[0], from: lineUpToCursor.length - match[0].length };
    },
  };
}

const complete = (line, notes = NOTES) => wikilinkCompletion(() => notes)(fakeContext(line));

// --- when it opens --------------------------------------------------------------------------

test('no menu without an opening bracket pair', () => {
  assert.equal(complete('just writing a sentence'), null);
  assert.equal(complete('a single [bracket'), null);
});

test('a bare `[[` opens the menu with everything', () => {
  // Requiring a first character would defeat the point: the whole reason to complete a link
  // is not having to know the name.
  const result = complete('see [[');
  assert.equal(result.options.length, NOTES.length);
});

test('the menu closes once the link is finished', () => {
  // The cursor has moved past a completed link, and re-matching it would reopen the menu
  // over text that is already a link.
  assert.equal(complete('see [[weekly-review]] and more'), null);
});

test('a closing bracket ends the search', () => {
  // The pattern cannot span a `]`, so a stray one between the brackets and the cursor means
  // this is no longer an open link and the menu stays shut.
  assert.equal(complete('a [[x] y'), null);
});

// --- where the replacement starts -------------------------------------------------------------

test('the range starts after the brackets, so they are not replaced', () => {
  const result = complete('see [[we');
  assert.equal(result.from, 'see [['.length);
});

// --- what it offers ------------------------------------------------------------------------------

test('options are labelled with the title, not the path', () => {
  const result = complete('see [[we');
  assert.equal(result.options[0].label, 'weekly-review');
});

test('the folder is the detail, and is empty at the vault root', () => {
  const byLabel = Object.fromEntries(complete('see [[').options.map((o) => [o.label, o.detail]));
  assert.equal(byLabel['weekly-review'], 'meetings');
  assert.equal(byLabel.inbox, '');
});

test('the best match comes first', () => {
  assert.equal(complete('see [[wr').options[0].label, 'weekly-review');
  assert.equal(complete('see [[suc').options[0].label, 'on-the-succession');
});

test('a folder name narrows to the notes in it', () => {
  const labels = complete('see [[meet').options.map((o) => o.label);
  assert.deepEqual([...labels].sort(), ['monday-standup', 'weekly-review']);
});

test('nothing matching means no options rather than everything', () => {
  assert.deepEqual(complete('see [[zzzzz').options, []);
});

test('an empty vault offers no menu at all', () => {
  assert.equal(complete('see [[', []), null);
});

// --- ordering with no query ------------------------------------------------------------------------

test('with no query the most recently edited comes first', () => {
  const labels = complete('see [[').options.map((o) => o.label);
  assert.equal(labels[0], 'inbox', 'mtime 400 is the newest');
});

// --- our ranking is the order ----------------------------------------------------------------------

test('CodeMirror is told not to filter', () => {
  // Its own filter is a prefix match and would drop `weekly-review` for the query `wr`,
  // which is exactly the kind of match this matcher exists to find.
  assert.equal(complete('see [[wr').filter, false);
});

// --- helpers --------------------------------------------------------------------------------------

test('titleOf strips the folder and the extension', () => {
  assert.equal(titleOf('a/b/Some Note.md'), 'Some Note');
  assert.equal(titleOf('plain.markdown'), 'plain');
});

test('rankNotes caps what it returns', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ path: `note-${i}.md`, mtimeMs: i }));
  assert.equal(rankNotes('note', many).length, 30);
});
