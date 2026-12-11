/*
 * Line heights read again when the type changes size.
 *
 * CodeMirror sizes its content box from its own height map, so a zoom or font change leaves
 * that box — the one thing its measure pass checks — the same height, and it keeps the old
 * size's line heights: every click below the change lands that far from where it was aimed.
 * A change of theme makes it measure the lines again, so each layout event swaps in a fresh,
 * empty one.
 */

import { Compartment } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

const slot = new Compartment();

export function remeasure() {
  return [
    slot.of(EditorView.theme({})),
    ViewPlugin.define((view) => {
      const again = () => view.dispatch({ effects: slot.reconfigure(EditorView.theme({})) });
      window.addEventListener('integra:title-layout', again);
      return { destroy: () => window.removeEventListener('integra:title-layout', again) };
    }),
  ];
}
