/*
 * The editing features Obsidian has at its core that are CodeMirror's to give rather than
 * ours to write: find and replace, folding, multiple cursors, and the three editor options
 * (line numbers, Vim keys, spellcheck).
 *
 *   ⌘F         find in the note (⌘G / ⇧⌘G next and previous, Esc closes)
 *   ⌘H         find and replace
 *   ⌘D         add the next occurrence of the selection as another cursor
 *   ⌥-click    add a cursor; ⌥⇧-drag selects a column
 *   ⌘⌥↑/↓      add a cursor on the line above / below
 *   ⌘⌥[ / ]    fold / unfold the heading or list the cursor is in
 *   ⌘/         comment out the selection or line with `%%` (comments.js)
 *
 * Folding is the markdown language's own: a heading folds to the next heading of its level
 * or higher, a list item folds its children, a code block its body. The arrow for it sits in
 * a gutter that only shows on hover, as in Obsidian.
 */

import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, rectangularSelection, crosshairCursor } from '@codemirror/view';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import { codeFolding, foldGutter, foldKeymap } from '@codemirror/language';
import { vim } from '@replit/codemirror-vim';
import { toggleComment } from './comments.js';
import { pasting, wrapSelection } from './paste.js';

/** The chevron a fold gutter shows: pointing down while open, right while folded. */
function marker(open) {
  const el = document.createElement('span');
  el.className = `cm-fold-marker${open ? '' : ' is-folded'}`;
  el.textContent = '›';
  el.title = open ? 'Fold' : 'Unfold';
  return el;
}

/** Everything that is always on. */
export function editorKit() {
  return [
    search({ top: true }),
    // The find bar in sentence case, with plainer words than CodeMirror's defaults.
    EditorState.phrases.of({
      next: 'Next', previous: 'Previous', all: 'Select all', 'match case': 'Match case',
      regexp: 'Regex', 'by word': 'Whole word', replace: 'Replace', 'replace all': 'Replace all',
      close: 'Close', Find: 'Find', Replace: 'Replace with',
    }),
    codeFolding({
      placeholderDOM(view, onclick) {
        const el = document.createElement('span');
        el.className = 'cm-fold-placeholder';
        el.textContent = '…';
        el.title = 'Unfold';
        el.onclick = onclick;
        return el;
      },
    }),
    foldGutter({ markerDOM: marker }),
    pasting(),
    wrapSelection,
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey),
    rectangularSelection({ eventFilter: (event) => event.altKey && event.shiftKey }),
    crosshairCursor({ key: 'Alt' }),
    // Above the default keymap, whose ⌘/ would insert an HTML comment.
    Prec.high(keymap.of([{ key: 'Mod-/', run: toggleComment }])),
    keymap.of([
      { key: 'Mod-h', run: openSearchPanel, preventDefault: true },
      ...searchKeymap,
      ...foldKeymap,
    ]),
  ];
}

/*
 * The options, each in its own compartment so Settings can switch it on the open note
 * without a reload. Vim is the exception to "order does not matter": its keymap has to run
 * before every other, so it is placed first in the editor's extensions.
 */
export const options = {
  vim: new Compartment(),
  lineNumbers: new Compartment(),
  spellcheck: new Compartment(),
};

/** The extension each option contributes for a given value. */
export const optionExtension = {
  vim: (on) => (on ? vim() : []),
  lineNumbers: (on) => (on ? lineNumbers() : []),
  // The platform's own checker: red underlines, and suggestions on right-click (main.js).
  spellcheck: (on) => EditorView.contentAttributes.of({ spellcheck: on ? 'true' : 'false' }),
};

/** Defaults, as Obsidian ships: spellcheck on, the others off. */
export const DEFAULT_OPTIONS = { vim: false, lineNumbers: false, spellcheck: true, source: false, readable: true };
