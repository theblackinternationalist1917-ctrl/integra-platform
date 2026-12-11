/*
 * Comments in the editor: each open thread's passage is washed in its writer's colour, clicking
 * one opens its thread, and a selection offers to start one. The marks move with the text as it
 * is edited (the controller places them from the anchors whenever the threads change; between
 * those they are mapped through each edit), so none of it touches the note's own text.
 */
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';

export const setMarks = StateEffect.define();

/** Open threads' passages: `{id, from, to, color}` in, decorations out. */
const marks = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setMarks)) continue;
      set = Decoration.set(effect.value.filter((m) => m.from < m.to && m.to <= tr.state.doc.length).map((m) => Decoration.mark({
        class: 'cm-note-comment', attributes: { 'data-thread': m.id, style: `--member: ${m.color}` }, inclusive: false,
      }).range(m.from, m.to)), true);
    }
    return set;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The threads whose passages cover `pos`, innermost (shortest) first. */
export function threadsAt(state, pos) {
  const found = [];
  state.field(marks).between(pos, pos, (from, to, value) => { found.push({ id: value.spec.attributes['data-thread'], length: to - from }); });
  return found.sort((a, b) => a.length - b.length).map((t) => t.id);
}

/**
 * The extension for a note open live. `controller` is told when the note opens (`opened(view)`) and
 * closes (`closed(view)`), when a passage is clicked (`clicked(id, event)`) and when the selection
 * changes (`selected(view)`).
 */
export function commentMarks(controller) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; controller.opened(view); }
    update(update) { if (update.selectionSet || update.docChanged || update.geometryChanged) controller.selected(update.view); }
    destroy() { controller.closed(this.view); }
  });
  return [marks, plugin, EditorView.domEventHandlers({
    click(event, view) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const [id] = pos == null || !view.state.selection.main.empty ? [] : threadsAt(view.state, pos);
      if (id) controller.clicked(id, event);
      return false;
    },
  })];
}
