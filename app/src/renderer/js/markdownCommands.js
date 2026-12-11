/*
 * Editing commands for markdown, and the keys that run them.
 *
 * These exist because the old app's menus advertised `Ctrl+B` and `Ctrl+I` and never bound
 * either — four shortcuts it named and never wired. `npm run check` now fails on an
 * advertised-but-unbound key, and these are the commands that make the claim true.
 *
 * Each toggle is symmetric: running it twice returns the text to what it was. That is the
 * property that makes a formatting key feel like a switch rather than a stamp, and it is
 * the one worth testing.
 */

import { EditorSelection } from '@codemirror/state';

/**
 * Wrap the selection in `mark`, or unwrap it if it is already wrapped.
 *
 * With no selection, wraps the word under the cursor — pressing bold mid-word and getting
 * `**` with the caret between them is technically correct and never what anyone wanted.
 */
function toggleWrap(mark) {
  return (view) => {
    const { state } = view;
    const changes = [];
    const ranges = [];

    for (const range of state.selection.ranges) {
      let { from, to } = range;

      // No selection: take the word around the caret. `\w` is too narrow for prose — a
      // hyphenated or apostrophised word is still one word to a reader.
      if (from === to) {
        const line = state.doc.lineAt(from);
        const offset = from - line.from;
        const before = /[\w'’-]*$/.exec(line.text.slice(0, offset))[0];
        const after = /^[\w'’-]*/.exec(line.text.slice(offset))[0];
        if (!before && !after) return false; // nothing to format, so leave the key alone
        from = line.from + offset - before.length;
        to = line.from + offset + after.length;
      }

      const text = state.sliceDoc(from, to);
      const outer = state.sliceDoc(
        Math.max(0, from - mark.length),
        Math.min(state.doc.length, to + mark.length),
      );

      if (text.startsWith(mark) && text.endsWith(mark) && text.length >= mark.length * 2) {
        // The marks are inside the selection.
        changes.push({ from, to, insert: text.slice(mark.length, -mark.length) });
        ranges.push(EditorSelection.range(from, to - mark.length * 2));
      } else if (outer.startsWith(mark) && outer.endsWith(mark)) {
        // The selection is the content and the marks sit just outside it.
        changes.push({ from: from - mark.length, to: to + mark.length, insert: text });
        ranges.push(EditorSelection.range(from - mark.length, to - mark.length));
      } else {
        changes.push({ from, to, insert: `${mark}${text}${mark}` });
        ranges.push(EditorSelection.range(from + mark.length, to + mark.length));
      }
    }

    view.dispatch(
      state.update({
        changes,
        selection: EditorSelection.create(ranges, state.selection.mainIndex),
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

export const toggleBold = toggleWrap('**');
export const toggleItalic = toggleWrap('*');
export const toggleInlineCode = toggleWrap('`');
export const toggleStrikethrough = toggleWrap('~~');

/**
 * Toggle the task checkbox on the lines the selection touches.
 *
 * Also reachable by clicking the rendered box, which is what most people will do. The
 * keyboard route exists because a checkbox you can only tick with a mouse is one you
 * cannot tick while typing.
 */
export function toggleTask(view) {
  const { state } = view;
  const changes = [];
  const seen = new Set();

  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let n = first; n <= last; n += 1) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const match = /^(\s*[-*+]\s+\[)([ xX])(\])/.exec(line.text);
      if (!match) continue;
      const at = line.from + match[1].length;
      changes.push({ from: at, to: at + 1, insert: match[2] === ' ' ? 'x' : ' ' });
    }
  }
  if (!changes.length) return false;
  view.dispatch(state.update({ changes }));
  return true;
}

/**
 * Toggle a line prefix on every line the selection touches.
 *
 * One function for headings, quotes and bullets because they are one operation: a token at
 * the head of the line, removed if it is already the token asked for and replaced if it is a
 * different one. Writing them separately is how `## ` ends up prepended to a `# ` heading.
 *
 * @param {string} prefix the exact token, including its trailing space
 * @param {RegExp} family every token this prefix competes with, anchored at the line start
 */
function togglePrefix(prefix, family) {
  return (view) => {
    const { state } = view;
    const changes = [];
    const seen = new Set();

    for (const range of state.selection.ranges) {
      const first = state.doc.lineAt(range.from).number;
      const last = state.doc.lineAt(range.to).number;
      for (let n = first; n <= last; n += 1) {
        if (seen.has(n)) continue;
        seen.add(n);
        const line = state.doc.line(n);
        const current = family.exec(line.text)?.[0] ?? '';
        // Already exactly this? Then the button is a toggle and takes it off again.
        const insert = current === prefix ? '' : prefix;
        if (current === insert) continue;
        changes.push({ from: line.from, to: line.from + current.length, insert });
      }
    }
    if (!changes.length) return false;
    view.dispatch(state.update({ changes, scrollIntoView: true }));
    return true;
  };
}

const HEADING = /^#{1,6} /;
const QUOTE = /^> /;
const BULLET = /^([-*+]|\d+[.)]) /;

export const setHeading = (level) => togglePrefix(`${'#'.repeat(level)} `, HEADING);
export const toggleQuote = togglePrefix('> ', QUOTE);
export const toggleBullet = togglePrefix('- ', BULLET);
export const toggleHighlight = toggleWrap('==');

/**
 * A numbered list over the selected lines, counted 1, 2, 3 — or, if they already are one,
 * back to plain lines. A bullet on a line is replaced rather than kept beside the number.
 */
export function toggleNumbered(view) {
  const { state } = view;
  const lines = [];
  for (const range of state.selection.ranges) {
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n += 1) {
      if (!lines.includes(n)) lines.push(n);
    }
  }
  const numbered = lines.every((n) => /^\d+[.)] /.test(state.doc.line(n).text));
  const changes = lines.map((n, i) => {
    const line = state.doc.line(n);
    const current = BULLET.exec(line.text)?.[0] ?? '';
    return { from: line.from, to: line.from + current.length, insert: numbered ? '' : `${i + 1}. ` };
  });
  view.dispatch(state.update({ changes, scrollIntoView: true }));
  return true;
}

/**
 * Wrap the selection as a link.
 *
 * A selection that is already a URL becomes the target and the caret lands in the label,
 * because pasting a URL and then naming it is the common order. Anything else becomes the
 * label, with the caret in the empty target.
 */
export function insertLink(view) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim());
  const insert = isUrl ? `[](${text.trim()})` : `[${text}]()`;
  // Inside the brackets for a URL, inside the parens otherwise — in both cases on the part
  // that still has to be typed.
  const caret = isUrl ? from + 1 : from + 1 + text.length + 2;
  view.dispatch(state.update({
    changes: { from, to, insert },
    selection: { anchor: caret },
    scrollIntoView: true,
  }));
  return true;
}

/** The bindings. Combos match `keys.js`, which is what `npm run check` compares against. */
export const markdownKeymap = [
  { key: 'Mod-b', run: toggleBold, preventDefault: true },
  { key: 'Mod-i', run: toggleItalic, preventDefault: true },
  { key: 'Mod-e', run: toggleInlineCode, preventDefault: true },
  { key: 'Mod-Shift-x', run: toggleStrikethrough, preventDefault: true },
  { key: 'Mod-Enter', run: toggleTask, preventDefault: true },
  { key: 'Mod-k', run: insertLink, preventDefault: true },
];
