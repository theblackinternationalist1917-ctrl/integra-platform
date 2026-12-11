import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { reading } from './livePreview.js';
import { isRemote } from './collabEditor.js';

const spoken = StateEffect.define();
const row = Decoration.line({ class: 'cm-reading-aloud' });
const spokenParagraph = StateField.define({
  create: () => null,
  update(range, tr) {
    for (const effect of tr.effects) if (effect.is(spoken)) return effect.value;
    return range && tr.docChanged ? { from: tr.changes.mapPos(range.from), to: tr.changes.mapPos(range.to) } : range;
  },
  provide: field => EditorView.decorations.compute([field, 'doc'], state => {
    const range = state.field(field);
    if (!range || range.from >= range.to) return Decoration.none;
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to - 1).number;
    const lines = [];
    for (let n = first; n <= last; n++) lines.push(row.range(state.doc.line(n).from));
    return Decoration.set(lines);
  }),
});

export function readingExtensions(on, external) {
  if (!on) return [];
  return [reading.of(true), EditorView.editable.of(false), EditorState.readOnly.of(true), spokenParagraph,
    // Toolbar commands can dispatch even when readOnly is set.
    EditorState.changeFilter.of(tr => Boolean(tr.annotation(external)) || isRemote(tr))];
}

export function highlightParagraph(view, range) {
  const current = view.state.field(spokenParagraph, false);
  if (current === undefined || (current?.from === range?.start && current?.to === range?.end)) return;
  const { length } = view.state.doc;
  const next = range && { from: Math.min(range.start, length), to: Math.min(range.end, length) };
  const effects = [spoken.of(next)];
  if (next && next.from < next.to) effects.push(EditorView.scrollIntoView(next.from, { y: 'nearest' }));
  view.dispatch({ effects });
}
