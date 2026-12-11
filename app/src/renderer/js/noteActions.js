import { menu } from './contextMenu.js';
import { openSearchPanel } from '@codemirror/search';
import { REVEAL } from './platform.js';
import { addToQuickNote, wikilink } from './refsMake.js';

/** Actions for the open note, anchored beside the reading/source toggle. */
export function noteActions({ editor, api, toggleReading, exportPdf, publishToNetwork, rename, setStatus, flushTitle, refreshTitle }) {
  const run = fn => async () => {
    try { await fn(); } catch (error) { setStatus(error.message); }
  };
  return button => {
    const path = editor.path;
    if (!path) return;
    const { left, bottom } = button.getBoundingClientRect();
    menu(left, bottom + 4, [
      { label: 'Reading view', checked: editor.reading, run: toggleReading },
      { label: 'Source mode', checked: editor.options.source, disabled: editor.reading,
        run: run(async () => {
          await flushTitle();
          editor.setOptions({ source: !editor.options.source });
          refreshTitle();
          await api.prefs.set({ editor: editor.options });
        }) },
      '-',
      { label: 'Rename…', disabled: !editor.canRename, run: run(rename) },
      { label: 'Export to PDF…', run: run(() => exportPdf(path)) },
      ...(publishToNetwork ? [{ label: 'Publish to network…', run: run(() => publishToNetwork(path)) }] : []),
      { label: 'Present as slides', run: run(() => import('./slides.js').then((m) => m.presentNote(editor, api.vault, setStatus))) },
      '-',
      { label: 'Find…', run: () => { editor.focus(); openSearchPanel(editor.view); } },
      { label: 'Copy link', run: run(() => navigator.clipboard.writeText(`[[${path.replace(/\.md$/i, '')}]]`)) },
      { label: 'Add to quick note…', run: () => addToQuickNote({ api, setStatus }, [wikilink(path)], left, bottom + 4) },
      { label: 'Copy path', run: run(() => navigator.clipboard.writeText(path)) },
      '-',
      { label: 'Open in default app', run: run(async () => { await editor.flush(); await api.vault.openExternal(path); }) },
      { label: REVEAL, run: run(() => api.vault.reveal(path)) },
    ]);
  };
}
