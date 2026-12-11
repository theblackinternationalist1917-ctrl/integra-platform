/*
 * Autocomplete for `[[wikilinks]]`.
 *
 * Linking is the thing a vault is for, and until now it required remembering a note's exact
 * name — which means the links you make are the ones you can already recall, and the whole
 * structure quietly biases toward whatever you happened to name well. Completing them is
 * less a convenience than the difference between links you write and links you don't.
 *
 * Ranked with the same matcher as the palette, so typing `wr` finds `weekly-review` in both
 * places and means the same thing in both. One notion of "matches" across the app.
 */

import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { rank } from './fuzzy.js';
import { headingCompletion, tagCompletion } from './completeMore.js';
import { titleOf } from './notes.js';

export { titleOf };

/** How many notes a menu can show before it stops being a menu. */
const LIMIT = 30;

/**
 * The notes worth offering for `query`, best first.
 *
 * Matched against the full path but labelled with the title, because the folder is a real
 * way to find a note — `meetings/` narrows usefully — while the folder is not what a link
 * should read as once it is written.
 */
export function rankNotes(query, notes) {
  return rank(query, notes, (note) => note.path, {
    paths: true,
    sort: (a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) || a.path.localeCompare(b.path),
  }).slice(0, LIMIT);
}

/**
 * Insert the chosen note, leaving the cursor after the closing brackets.
 *
 * `closeBrackets` has usually already supplied `]]`, so this checks rather than assumes:
 * adding a second pair is a worse outcome than the small cost of looking.
 */
function applyLink(view, label, from, to) {
  const closing = view.state.sliceDoc(to, to + 2) === ']]';
  const insert = closing ? label : `${label}]]`;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length + (closing ? 2 : 0) },
    scrollIntoView: true,
  });
}

/**
 * A completion source over the vault's notes.
 *
 * @param {() => Array} getNotes the current note list — a function, because the vault
 *   changes and a source holding a startup snapshot offers notes that no longer exist.
 */
export function wikilinkCompletion(getNotes) {
  return (context) => {
    // Everything after `[[` up to the cursor, stopping at a `]` or a newline so a completed
    // link is not re-matched when the cursor passes back over it.
    const before = context.matchBefore(/\[\[[^\]\n]*/);
    if (!before) return null;

    const query = before.text.slice(2);
    // `[[Note#` is a heading, `[[Note|` an alias: completeMore.js, or nothing to offer.
    if (/[#|]/.test(query)) return null;
    // An empty `[[` still opens the menu: the whole point is not having to know the name,
    // and requiring a first character to see anything defeats it.
    const notes = getNotes() || [];
    if (!notes.length) return null;

    const from = before.from + 2;
    return {
      from,
      options: rankNotes(query, notes).map(({ item }) => ({
        label: titleOf(item.path),
        // The folder as the detail line, so two notes with the same title are telling apart.
        detail: item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '',
        type: 'text',
        apply: (view, _completion, applyFrom, applyTo) =>
          applyLink(view, titleOf(item.path), applyFrom, applyTo),
      })),
      // Our own ranking is the order, so CodeMirror must not re-sort or re-filter it — its
      // filter is a prefix match and would drop `weekly-review` for the query `wr`.
      filter: false,
    };
  };
}

/**
 * The extension.
 *
 * `completionKeymap` goes ahead of the editor's own keys in `editor.js`. Its handlers return
 * false when no menu is open, so binding it first costs nothing — and binding it after would
 * mean `Enter` reached list continuation first and a completion could never be accepted.
 */
export function completion(getNotes, vault) {
  return [
    autocompletion({
      override: [wikilinkCompletion(getNotes), headingCompletion(getNotes, vault), tagCompletion()],
      // The menu is for links, not for words. Opening it on every keystroke in a prose
      // document would be a popup over the text you are writing.
      activateOnTyping: true,
      closeOnBlur: true,
      icons: false,
      defaultKeymap: false, // bound explicitly in the editor's keymap, in a known order
    }),
  ];
}

export { completionKeymap };
