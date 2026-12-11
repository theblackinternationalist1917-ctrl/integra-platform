import { toolbar } from './toolbar.js';
import { titleFormat } from './titleFormat.js';
import { noteActions } from './noteActions.js';

/** The note's formatting, view toggle and actions share one toolbar. */
export function noteBar({ host, editor, api, getTitle, exportPdf, publishToNetwork, close, setStatus }) {
  const layout = titleFormat(api.prefs);
  const bar = toolbar(host, {
    onTitleFormat: layout.open,
    onNoteMenu: async button => { await getTitle().flush(); actions(button); },
    getView: () => editor.isOpen ? editor.view : null,
    platform: api.platform,
    onReading: async on => { await getTitle().flush(); editor.setReading(on); getTitle().refresh(); },
    onClose: async () => { await getTitle().flush(); close(); },
  });
  const actions = noteActions({ editor, api, exportPdf, publishToNetwork, setStatus, flushTitle: () => getTitle().flush(),
    refreshTitle: () => getTitle().refresh(),
    toggleReading: () => bar.toggleReading(), rename: async () => {
      if (editor.reading) await bar.toggleReading();
      if (editor.options.source) {
        editor.setOptions({ source: false });
        await api.prefs.set({ editor: editor.options });
      }
      getTitle().refresh(); getTitle().focus();
    } });
  return { bar, layout };
}
