/*
 * The matcher, tested on the property that actually matters: **ranking**.
 *
 * Whether a subsequence exists is the easy half and almost never the bug. The bug is that
 * the right answer comes fourth. So most of what follows asserts an ordering between two
 * candidates that both match, which is the thing a person notices.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { match, matchPath, rank } from '../src/renderer/js/fuzzy.js';

/** True when `a` outranks `b` for `query`. */
const beats = (query, a, b) => {
  const first = matchPath(query, a);
  const second = matchPath(query, b);
  assert.ok(first, `${a} should match ${query}`);
  assert.ok(second, `${b} should match ${query}`);
  return first.score > second.score;
};

// --- matching at all ---------------------------------------------------------------------

test('a subsequence matches, in order', () => {
  assert.ok(match('mtg', 'meeting'));
  assert.equal(match('gtm', 'meeting'), null, 'order must be respected');
});

test('matching is case-insensitive but the indices are into the original', () => {
  const found = match('mn', 'MeetingNotes');
  assert.deepEqual(found.matches, [0, 7]);
});

test('an empty query matches everything with no highlight', () => {
  assert.deepEqual(match('', 'anything'), { score: 0, matches: [] });
});

test('a query longer than the text cannot match', () => {
  assert.equal(match('meeting', 'met'), null);
});

// --- ranking ------------------------------------------------------------------------------

test('the filename beats the folder', () => {
  assert.ok(beats('meeting', 'notes/meeting.md', 'meeting/notes.md'));
});

test('a whole word beats scattered characters', () => {
  assert.ok(beats('meeting', 'meeting.md', 'my-evening-teaching.md'));
});

test('a word start beats a match mid-word', () => {
  assert.ok(beats('note', 'daily/note.md', 'keynotes.md'));
});

test('a prefix beats a later match', () => {
  assert.ok(beats('succ', 'succession.md', 'on-the-succession.md'));
});

test('consecutive characters beat the same count spread out', () => {
  assert.ok(beats('abc', 'abc.md', 'a-b-c.md'));
});

test('camel case counts as a word boundary', () => {
  assert.ok(beats('mn', 'MeetingNotes.md', 'monday.md'));
});

// --- the case greedy matching gets wrong ---------------------------------------------------

test('a later character is preferred when it scores better overall', () => {
  // Greedy takes the first `t` and the first `e` and cannot reconsider. The `te` of
  // `template` is a run at a word start and should win over the scattered earlier letters.
  const found = match('tem', 'meeting-notes/template.md');
  const text = 'meeting-notes/template.md';
  assert.equal(found.matches.map((i) => text[i]).join(''), 'tem');
  assert.ok(found.matches[1] === found.matches[0] + 1, 'the run should be taken intact');
});

// --- rank() ---------------------------------------------------------------------------------

test('rank drops what does not match and orders what does', () => {
  const items = ['inbox.md', 'notes/meeting.md', 'meeting/agenda.md', 'archive.md'];
  const out = rank('meeting', items, (i) => i, { paths: true }).map((r) => r.item);
  assert.deepEqual(out, ['notes/meeting.md', 'meeting/agenda.md']);
});

test('an empty query keeps every item, in the tiebreak order', () => {
  const items = ['b.md', 'a.md', 'c.md'];
  const out = rank('', items, (i) => i, { sort: (x, y) => x.localeCompare(y) }).map((r) => r.item);
  assert.deepEqual(out, ['a.md', 'b.md', 'c.md']);
});

test('every returned match carries indices that spell the query', () => {
  const items = ['notes/weekly-review.md', 'wr.md', 'work/reports.md'];
  for (const { item, matches } of rank('wr', items, (i) => i, { paths: true })) {
    assert.equal(matches.map((i) => item[i]).join('').toLowerCase(), 'wr');
    // Highlight ranges that are not strictly increasing would render as overlapping marks.
    for (let i = 1; i < matches.length; i += 1) assert.ok(matches[i] > matches[i - 1]);
  }
});
