import { pluginHost } from './pluginHost.js';
import { centreViews } from './centreViews.js';
import { highlightParagraph } from './editorReading.js';

/** Start the plugin host for this window: what a plugin may read of the open note, and the switch in Settings. */
export function pluginSetup({ api, editor, browser, setStatus }) {
  if (!api.plugins) return null;
  const current = () => {
    if (browser?.isOpen()) return browser.reader.current();
    if (!editor.isOpen || centreViews.activeViews().length) return null;
    return { path: editor.path, reading: editor.reading };
  };
  const note = () => {
    const source = current();
    if (!source || source.kind === 'web') return source;
    const { from, to, head } = editor.view.state.selection.main;
    return { ...source, text: editor.value, cursor: head, selectionStart: from, selection: from === to ? '' : editor.view.state.sliceDoc(from, to) };
  };
  const highlight = range => {
    if (!range || !browser?.isOpen()) highlightParagraph(editor.view, range);
    if (!range || browser?.isOpen()) browser?.reader.highlight(range);
  };
  const host = pluginHost({ api, slot: document.getElementById('plugin-slot'), layer: document.getElementById('plugin-layer'), getNote: note, highlight, setStatus });
  document.addEventListener('integra:plugins', event => host.sync(event.detail.renderers));
  let last = current();
  const sync = () => {
    const next = current();
    if (next?.path === last?.path && next?.reading === last?.reading && next?.kind === last?.kind) return;
    last = next;
    host.noteChanged(next?.path ?? null);
  };
  editor.view.dom.addEventListener('integra:note-view-changed', sync);
  document.addEventListener('integra:browser-reading-changed', sync);
  centreViews.onChange(sync);
  host.start().catch(() => {});
  return host;
}
