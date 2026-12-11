/*
 * The formatting commands, and the property that matters: they are toggles.
 *
 * Running one twice must return the text to what it was. That is what makes a formatting
 * key feel like a switch rather than a stamp, and it is the behaviour that quietly breaks
 * when wrapping and unwrapping are written as separate paths.
 *
 * Commands take a view, but only use `state` and `dispatch`, so a four-line fake is enough
 * — no DOM, no CodeMirror view layer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  toggleBold,
  toggleItalic,
  toggleInlineCode,
  toggleTask,
} from '../src/renderer/js/markdownCommands.js';

/** A view that is just a mutable state plus dispatch. */
function fakeView(doc, selection) {
  const view = {
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage })],
      selection,
    }),
  };
  view.dispatch = (spec) => {
    view.state = spec.state ?? view.state.update(spec).state;
  };
  return view;
}

const select = (from, to = from) => EditorSelection.single(from, to);

/** Apply `command` `times` over, and return the resulting document. */
function run(command, doc, selection, times = 1) {
  const view = fakeView(doc, selection);
  for (let i = 0; i < times; i += 1) command(view);
  return view.state.doc.toString();
}

// --- wrapping --------------------------------------------------------------------------

test('bold wraps the selection', () => {
  assert.equal(run(toggleBold, 'make this bold', select(5, 9)), 'make **this** bold');
});

test('italic wraps with a single mark', () => {
  assert.equal(run(toggleItalic, 'make this italic', select(5, 9)), 'make *this* italic');
});

test('inline code wraps with a backtick', () => {
  assert.equal(run(toggleInlineCode, 'the value here', select(4, 9)), 'the `value` here');
});

// --- the toggle property ------------------------------------------------------------------

test('bold twice returns the original text', () => {
  const doc = 'make this bold';
  assert.equal(run(toggleBold, doc, select(5, 9), 2), doc);
});

test('italic twice returns the original text', () => {
  const doc = 'make this italic';
  assert.equal(run(toggleItalic, doc, select(5, 9), 2), doc);
});

test('bold unwraps when the marks sit just outside the selection', () => {
  // Selecting the word but not its asterisks is what happens after a double-click.
  assert.equal(run(toggleBold, 'make **this** bold', select(7, 11)), 'make this bold');
});

// --- no selection ---------------------------------------------------------------------------

test('with no selection, bold takes the word under the caret', () => {
  assert.equal(run(toggleBold, 'make this bold', select(7)), 'make **this** bold');
});

test('a caret in whitespace with no word does nothing', () => {
  const view = fakeView('a   b', select(2));
  assert.equal(toggleBold(view), false, 'the key should be left for another handler');
  assert.equal(view.state.doc.toString(), 'a   b');
});

test("hyphens and apostrophes are part of a word to a reader", () => {
  assert.equal(run(toggleBold, "it's well-known here", select(9)), "it's **well-known** here");
});

// --- tasks -------------------------------------------------------------------------------------

test('a task toggles both ways', () => {
  assert.equal(run(toggleTask, '- [ ] thing', select(8)), '- [x] thing');
  assert.equal(run(toggleTask, '- [x] thing', select(8)), '- [ ] thing');
  assert.equal(run(toggleTask, '- [ ] thing', select(8), 2), '- [ ] thing');
});

test('a task toggles every line the selection touches', () => {
  const doc = '- [ ] one\n- [ ] two\n- [ ] three';
  assert.equal(run(toggleTask, doc, select(2, 14)), '- [x] one\n- [x] two\n- [ ] three');
});

test('a plain list item is not a task', () => {
  const view = fakeView('- just an item', select(4));
  assert.equal(toggleTask(view), false);
  assert.equal(view.state.doc.toString(), '- just an item');
});

test('an uppercase X counts as checked', () => {
  assert.equal(run(toggleTask, '- [X] thing', select(8)), '- [ ] thing');
});
