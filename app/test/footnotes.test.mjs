/* Footnotes: numbered by first reference, definitions found, markers replaced. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { scan, firstRef } from '../src/renderer/js/footnotes.js';
import { build } from '../src/renderer/js/livePreview.js';

const doc = 'One[^b] and two[^a], one again[^b].\n\n[^a]: Second.\n[^b]: First.\n\nX';

test('numbers follow first reference, not the id', () => {
  const { numbers, defs } = scan(doc);
  assert.deepEqual([...numbers], [['b', 1], ['a', 2]]);
  assert.equal(defs.get('a').text, 'Second.');
  assert.equal(doc.slice(defs.get('b').at, defs.get('b').at + 4), '[^b]');
  assert.equal(firstRef(doc, 'a'), doc.indexOf('[^a]'));
});

test('references and definition markers render as numbers away from the caret', () => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })], selection: { anchor: doc.length } });
  const out = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] }).between(0, doc.length, (from, to, deco) => {
    if (deco.spec.widget) out.push([doc.slice(from, to), deco.spec.widget.text]);
  });
  assert.deepEqual(out, [['[^b]', '1'], ['[^a]', '2'], ['[^b]', '1'], ['[^a]: ', '2.'], ['[^b]: ', '1.']]);
});
