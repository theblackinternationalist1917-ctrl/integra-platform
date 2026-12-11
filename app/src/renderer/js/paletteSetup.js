/*
 * The palette (palette.js), fed from the window: notes for quick open, the keymap's actions
 * for the command palette, and the open note's headings for "go to heading".
 */
import { Palette } from './palette.js';
import { ACTIONS, formatCombo } from './keys.js';
import { headings as outlineOf } from './outline.js';

export function paletteSetup({ keymap, platform, editor, tree, getNotes }) {
  return new Palette(
    {
      notes: getNotes,
      // Built fresh each time so a rebound key shows its new combo, and so an action that is
      // declared but has no handler never appears as something you can run.
      commands: () => ACTIONS.filter((a) => keymap.handlers.has(a.id)).map((a) => ({
        ...a,
        combo: keymap.bindings[a.id] ? formatCombo(keymap.bindings[a.id], platform) : '',
      })),
      /** The open note's headings — empty when nothing is open, so the list is simply empty. */
      headings: () => (editor.isOpen ? outlineOf(editor.value) : []),
      openNote: (path) => tree.onOpen(path),
      goToLine: (line) => editor.gotoLine(line),
      runCommand: (id) => keymap.handlers.get(id)?.(),
      restoreFocus: () => (editor.isOpen ? editor.focus() : null),
    },
    keymap,
  );
}
