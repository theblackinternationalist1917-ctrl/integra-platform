/*
 * Where a comment sits in a note (commentsAnchor.js): its positions follow edits made around the
 * passage, and when a permission checkpoint has rebuilt the note's text they fall back to its words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { anchorFor, locate } from '../src/renderer/js/commentsAnchor.js';

const note = (text) => { const doc = new Y.Doc(), ytext = doc.getText('body'); ytext.insert(0, text); return ytext; };
const thread = (ytext, from, to) => ({ anchor: anchorFor(ytext, from, to), quote: ytext.toString().slice(from, to) });

test('a passage is followed through edits before, inside and after it', () => {
  const ytext = note('Revenue grew by twelve percent last year.');
  const t = thread(ytext, 16, 22); // "twelve"
  assert.deepEqual(locate(ytext, ytext.toString(), t), { from: 16, to: 22 });
  ytext.insert(0, 'Note: ');
  assert.equal(ytext.toString().slice(22, 28), 'twelve');
  assert.deepEqual(locate(ytext, ytext.toString(), t), { from: 22, to: 28 });
  ytext.insert(25, 'ty-');
  const now = locate(ytext, ytext.toString(), t);
  assert.equal(ytext.toString().slice(now.from, now.to), 'twety-lve', 'typing inside it stays inside it');
  ytext.insert(ytext.length, ' More.');
  assert.equal(locate(ytext, ytext.toString(), t).from, 22);
});

test('after the text is rebuilt, the passage is found again by its words, nearest where it was', () => {
  const before = note('The plan is the plan. Later, the plan changes.\n\nThe  plan\nholds.');
  const t = thread(before, 60 - 11, 60 - 1); // "plan\nholds"
  const rebuilt = note(before.toString());
  assert.deepEqual(locate(rebuilt, rebuilt.toString(), t), { from: t.anchor.o, to: t.anchor.o + 'plan\nholds'.length });
  const wrong = { ...t, quote: 'the plan', anchor: { ...t.anchor, o: 40 } };
  assert.equal(locate(rebuilt, rebuilt.toString(), wrong).from, 29, 'of the matches, the one nearest where it was');
});

test('a passage whose words are gone cannot be placed, and says so', () => {
  const before = note('Alpha beta gamma.');
  const t = thread(before, 6, 10);
  const rebuilt = note('Alpha gamma.');
  assert.equal(locate(rebuilt, rebuilt.toString(), t), null);
  assert.equal(locate(rebuilt, rebuilt.toString(), { anchor: { s: 1, e: 2, o: 0 }, quote: '' }), null, 'nor can nonsense');
});
