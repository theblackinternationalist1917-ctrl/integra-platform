/*
 * The file explorer, connected to the rest of the window: the Files header's toggle, the
 * editor it covers, the tree that steers it, and what happens to an open note when the
 * explorer renames, moves or trashes it (it follows, or closes).
 */
import { fileExplorer } from './explorer.js';

export function wireExplorer({ api, els, editor, tree, keymap, refresh, setStatus, closeNote, exportPdf, publishToNetwork }) {
  const toggle = document.getElementById('toggle-explorer');
  const explorer = fileExplorer({
    host: document.querySelector('.body-row'),
    leftPanel: els.panelLeft,
    api,
    keymap,
    setStatus,
    vaultName: () => els.vaultName.textContent,
    openNote: (path) => tree.onOpen(path),
    openFile: (path) => tree.onOpenFile(path),
    flush: () => editor.flush(),
    exportPdf, publishToNetwork,
    afterChange: () => refresh(),
    /** The open note was moved, renamed, or trashed — alone or inside a folder. */
    afterMove(pairs) {
      for (const { from, to } of pairs) {
        const open = editor.path;
        if (!open || (open !== from && !open.startsWith(`${from}/`))) continue;
        if (to) tree.onOpen(to + open.slice(from.length));
        else closeNote();
      }
    },
    onVisibility(on) {
      toggle.classList.toggle('is-on', on);
      toggle.setAttribute('aria-pressed', String(on));
      // Back from the explorer, the editor measures again: its size may have changed under it.
      if (!on) requestAnimationFrame(() => editor.view.requestMeasure());
    },
  });
  toggle.addEventListener('click', () => explorer.toggle());
  return explorer;
}
