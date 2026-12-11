/*
 * Comments: `%%like this%%`, inline or across lines. Obsidian's syntax, so notes carry over.
 *
 * While editing they are dimmed rather than hidden — a comment you cannot see is one you
 * delete by accident — and in reading view they are gone. ⌘/ toggles one: around the
 * selection, or, with nothing selected, around the whole line (Obsidian inserts an empty
 * `%%%%` there, which is rarely what anyone wanted).
 */

import { StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { reading } from './livePreview.js';

const COMMENT = /%%[\s\S]*?%%/g;
const CODE = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText']);
const DIM = Decoration.mark({ class: 'cm-comment' });

/** Every comment's range, leaving `%%` inside code alone. */
export function commentRanges(state) {
  const text = state.doc.toString();
  if (!text.includes('%%')) return [];
  const tree = syntaxTree(state);
  const out = [];
  for (const m of text.matchAll(COMMENT)) {
    let inCode = false;
    for (let n = tree.resolveInner(m.index, 1); n; n = n.parent) if (CODE.has(n.name)) { inCode = true; break; }
    if (!inCode) out.push({ from: m.index, to: m.index + m[0].length });
  }
  return out;
}

function build(state) {
  const read = state.facet(reading);
  return Decoration.set(commentRanges(state).map(({ from, to }) => {
    if (!read) return DIM.range(from, to);
    // A comment that is a whole line or lines goes with its line breaks, so reading view
    // does not show a blank line where it was.
    const start = state.doc.lineAt(from);
    const end = state.doc.lineAt(to);
    const whole = start.from === from && end.to === to;
    if (whole) return Decoration.replace({ block: true }).range(from, to);
    // "a %%note%% b" reads "a b", not "a  b": the space before the comment goes with it.
    const spaced = from > start.from && state.sliceDoc(from - 1, from) === ' ' && /^\s|^$/.test(state.sliceDoc(to, to + 1));
    return Decoration.replace({}).range(spaced ? from - 1 : from, to);
  }));
}

const field = StateField.define({
  create: build,
  update(deco, tr) {
    if (!tr.docChanged && tr.startState.facet(reading) === tr.state.facet(reading)
      && syntaxTree(tr.startState) === syntaxTree(tr.state)) return deco;
    return build(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** ⌘/: wrap or unwrap the selection, or the caret's line, in `%%`. */
export function toggleComment(view) {
  if (view.state.readOnly) return false;
  const ranges = commentRanges(view.state);
  const changes = [];
  for (const r of view.state.selection.ranges) {
    const line = view.state.doc.lineAt(r.head);
    const [from, to] = r.empty ? [line.from, line.to] : [r.from, r.to];
    const inside = ranges.find((c) => c.from <= from && c.to >= to);
    if (inside) {
      changes.push({ from: inside.from, to: inside.from + 2 }, { from: inside.to - 2, to: inside.to });
    } else {
      changes.push({ from, insert: '%%' }, { from: to, insert: '%%' });
    }
  }
  view.dispatch({ changes, userEvent: 'input' });
  return true;
}

export function comments() {
  return field;
}
