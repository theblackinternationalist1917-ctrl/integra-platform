/*
 * Counts.
 *
 * The number itself is uninteresting; what matters is that it counts the same things a
 * person would. A bullet is not a word, frontmatter is not prose, and a hyphenated word is
 * one word.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countWords, readingMinutes, body, statsFor } from '../src/renderer/js/stats.js';

test('words are runs of non-whitespace containing a letter or a digit', () => {
  assert.equal(countWords('one two three'), 3);
  assert.equal(countWords('  spaced   out  '), 2);
  assert.equal(countWords(''), 0);
});

test('markdown punctuation on its own is not a word', () => {
  // Otherwise every bullet, quote marker and heading hash adds one.
  assert.equal(countWords('- one\n- two'), 2);
  assert.equal(countWords('> quoted text'), 2);
  assert.equal(countWords('# A heading'), 2);
});

test('a hyphenated or apostrophised word counts once', () => {
  assert.equal(countWords("it's well-known"), 2);
});

test('frontmatter is not part of the body', () => {
  const note = '---\ntitle: A\ntags:\n  - x\n---\n\nJust four words here';
  assert.equal(countWords(body(note)), 4);
});

test('an unterminated frontmatter block leaves the text alone', () => {
  // Someone is mid-edit; dropping to zero words while they type would be worse than wrong.
  const note = '---\ntitle: A\n\nstill writing';
  assert.equal(body(note), note);
});

test('a note with no frontmatter is all body', () => {
  assert.equal(body('# Note\n\ntext'), '# Note\n\ntext');
});

test('reading time never rounds a real note down to zero', () => {
  assert.equal(readingMinutes(0), 0);
  assert.equal(readingMinutes(1), 1);
  assert.equal(readingMinutes(225), 1);
  assert.equal(readingMinutes(900), 4);
});

test('a selection is counted instead of the note', () => {
  const stats = statsFor('---\ntitle: A\n---\n\nthe whole note is longer', 'three words here');
  assert.equal(stats.selected, true);
  assert.equal(stats.words, 3);
  assert.equal(stats.characters, 'three words here'.length);
});

test('with no selection the note is counted, without its frontmatter', () => {
  const stats = statsFor('---\ntitle: A\n---\n\nfour words go here');
  assert.equal(stats.selected, false);
  assert.equal(stats.words, 4);
});
