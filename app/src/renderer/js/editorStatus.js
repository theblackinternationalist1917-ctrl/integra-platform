/*
 * The editor's status-bar counts and save state (split from app.js).
 */
export function editorStatus({ els, api, getEditor, getTitle }) {
  return {
    /**
     * The status bar's counts. The bar itself comes and goes with the note's page (statusbar.css),
     * never with this, so it cannot appear a beat after the note; `null` (nothing open) empties it.
     */
    onStats(stats) {
      const counts = els.statusbar.querySelector('.status-counts');
      if (!stats) {
        counts.textContent = '';
        return;
      }
      const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
      // Words and characters only: the reading time was taken off the bar (user, 2026-10-04).
      const parts = [plural(stats.words, 'word'), plural(stats.characters, 'character')];
      counts.textContent = (stats.selected ? 'Selected: ' : '') + parts.join(' · ');
    },
    onState(state, detail, conflict) {
      const editor = getEditor();
      if (state === 'saved') getTitle()?.refresh();
      if (editor?.isOpen) api.assistant.buffer({ path: editor.path, content: editor.value });
      els.saveState.dataset.state = state;
      els.saveState.textContent =
        state === 'saving-local' ? 'Saving on this device…'
        : state === 'saved-local' ? 'Saved on this device'
        : state === 'recovered-local' ? 'Recovery copy saved — sharing pending'
        : state === 'saving' ? 'Saving…'
        : state === 'saved' ? 'Saved'
        : state === 'conflict' ? 'Changed on disk — not overwritten'
        : state === 'error' ? `Not saved: ${detail}`
        : '';
      if (conflict) console.warn('conflict, disk copy preserved', conflict.path);
    },
  };
}
