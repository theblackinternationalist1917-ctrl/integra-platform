// Use the regular note editor for a network draft. Only the form's Save publishes it.
import { Editor } from './editor.js';
import { toolbar } from './toolbar.js';
import { el } from './networkElements.js';

export function networkDocumentEditor(dialog, { text = '', title = 'Document', label = 'Document' } = {}) {
  const shell = el('div', 'net-document-editor'), bar = el('div'), host = el('div', 'editor-host net-document-page');
  const status = el('span', 'net-document-status'); status.setAttribute('role', 'status');
  shell.append(bar, host, status); dialog.body.append(shell);
  dialog.submit.disabled = true;
  let draft = text, closed = false;
  const editor = new Editor(host, {
    title: false,
    vault: {
      tree: async () => [],
      read: async path => ({ path, content: draft }),
      write: async (_path, content) => { draft = content; return { ok: true }; },
      storeMedia: async () => { throw new Error('Attach files through the network publishing controls.'); },
    },
    onStatus: message => { status.textContent = message; },
    onStats: stats => { status.textContent = stats ? `${stats.words} words` : ''; },
  });
  toolbar(bar, { getView: () => editor.view, platform: window.integra?.platform,
    onClose: () => dialog.node.requestClose(), onReading: on => editor.setReading(on) });
  bar.querySelector('.tb-more')?.remove();
  // Title formatting belongs to the surrounding note, which a network draft does not own.
  bar.querySelector('.tb-title')?.remove();
  editor.open(`${title.replace(/[/\\]/g, '-')}.md`).then(() => {
    if (closed) return;
    dialog.submit.disabled = false;
    editor.view.contentDOM.setAttribute('aria-label', label);
  }).catch(error => { if (!closed) dialog.error.textContent = error.message; });
  window.integra?.prefs?.get().then(prefs => { if (!closed) { if (prefs.editor) editor.setOptions(prefs.editor); if (prefs.zoom) host.style.setProperty('--zoom', prefs.zoom); } }).catch(() => {});
  const initialTitle = dialog.form.querySelector('[aria-label="Title"]')?.value;
  dialog.node.requestClose = () => {
    if (dialog.submit.disabled) return;
    if (editor.value !== text || dialog.form.querySelector('[aria-label="Title"]')?.value !== initialTitle) dialog.form.requestSubmit();
    else dialog.node.close();
  };
  dialog.node.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); if (!dialog.submit.disabled) dialog.form.requestSubmit(); }
    if (event.key.toLowerCase() === 'w') { event.preventDefault(); event.stopPropagation(); dialog.node.requestClose(); }
  }, true);
  const unflush = window.integra?.app?.onFlush(async () => {
    dialog.node.requestClose(); await dialog.node.saving;
    if (dialog.node.isConnected) throw new Error('Save the open network document before closing.');
  });
  dialog.node.addEventListener('close', () => { unflush?.(); closed = true; clearTimeout(editor.timer); editor.close(); editor.view.destroy(); }, { once: true });
  return { get value() { return editor.value; } };
}
