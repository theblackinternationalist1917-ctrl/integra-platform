/*
 * Reading view: live preview with the reveal rule off, and the frontmatter gone.
 *
 * Tested against a real `EditorState`, as `livePreview.test.mjs` is — no DOM, no view layer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { build, reading } from '../src/renderer/js/livePreview.js';
import { properties } from '../src/renderer/js/properties.js';

/** The text of every hidden range, with the caret parked inside the bold word. */
function hiddenWith(extensions) {
  const doc = 'Some **bold** text';
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), ...extensions],
    selection: { anchor: 9 },
  });
  const out = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] })
    .between(0, doc.length, (from, to) => { out.push(doc.slice(from, to)); });
  return out;
}

test('editing reveals the markers the caret is inside', () => {
  assert.deepEqual(hiddenWith([]), []);
});

test('reading hides them wherever the caret is', () => {
  assert.deepEqual(hiddenWith([reading.of(true)]), ['**', '**']);
});

test('reading hides the frontmatter and the blank lines after it', () => {
  const doc = '---\ntitle: x\n---\n\n# Body';
  const state = EditorState.create({ doc, extensions: [reading.of(true), properties()] });
  const ranges = [];
  for (const set of state.facet(EditorView.decorations)) {
    set.between(0, doc.length, (from, to, deco) => { ranges.push({ text: doc.slice(from, to), widget: deco.spec.widget }); });
  }
  assert.deepEqual(ranges, [{ text: '---\ntitle: x\n---\n', widget: undefined }]);
});

test('a horizontal rule hides its dashes away from the caret', () => {
  const doc = 'Above\n\n---\n\nBelow';
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })], selection: { anchor: doc.length } });
  const out = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] })
    .between(0, doc.length, (from, to, deco) => { out.push(deco.spec.class ?? doc.slice(from, to)); });
  assert.deepEqual(out, ['cm-hr', '---']);
});
