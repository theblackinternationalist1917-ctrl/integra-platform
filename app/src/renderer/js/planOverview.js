import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { markdownWithCode } from './code.js';
import { highlight } from './highlight.js';
import { renderers } from './preview.js';
import { reading } from './livePreview.js';
import { el, gicon, iconButton } from './goalsKit.js';

// Both sources use the note editor's Markdown renderers. A linked note is canonical;
// edits open that note through the existing editor, including its collaboration session.
// An Overview kept in the plan opens to read, and turns into an editor with the pencil: the
// text to edit, then Save, Save as a note…, Use a note… and Discard below it. Reading is the
// whole of it for anyone who cannot edit the plan (a shared vault's members, say).
export function planOverview(host, { api, change, adopted, openPath, notify, getFiles, inlineOnly = false }) {
  const root = el('section', 'po'); host.append(root);
  let doc, view = null, dirty = false, generation = 0, current, editing = false;
  const button = (label, run, cls = 'g-link') => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', () => Promise.resolve(run()).catch(e => notify(e.message))); return b; };
  async function render(next) {
    const switched = doc?.key !== next.key; doc = next; const ticket = ++generation;
    if (dirty && !switched) return;
    if (switched) { dirty = false; editing = false; }
    const read = await api.boards.overview(doc.source).catch(e => ({ kind: 'note', available: false, content: '', savedCopy: null, reason: e.message })); if (ticket !== generation) return;
    current = read; draw(read);
  }
  const editable = read => read.kind !== 'note' && doc.admin && !doc.conflict && !doc.archivedGroup;
  function setMode(on) {
    if (!on && dirty) return notify('Save or discard your changes first.');
    editing = on; draw(current);
    if (on) { view?.focus(); view?.dispatch({ selection: { anchor: view.state.doc.length } }); }
  }
  async function save({ stay = false } = {}) {
    if (!view) return null;
    const fresh = await change([{ action: 'overview', value: { kind: 'inline', content: view.state.doc.toString(), note: null } }]);
    if (fresh) { dirty = false; if (!stay) editing = false; await render(fresh); }
    return fresh;
  }
  function draw(read) {
    view?.destroy(); view = null; root.replaceChildren();
    if (!editable(read)) editing = false;
    root.classList.toggle('is-editing', editing);
    // The label, what it is drawn from, and the switch between reading and editing.
    const head = el('div', 'po-head'), tools = el('div', 'po-tools'); head.append(el('h2', 'pb-label', 'Overview'), tools); root.append(head);
    if (!read.available) {
      root.append(el('p', 'po-unavailable', 'The Overview note is unavailable.'));
      if (read.savedCopy !== null) {
        root.append(el('p', 'g-hint', 'A saved copy is available. It may differ from the current note.'));
        const copy = el('pre', 'po-saved-copy', read.savedCopy); root.append(copy);
        if (doc.admin) tools.append(button('Keep saved copy in Overview', () => source('unlink', { useSavedCopy: true })));
      }
      tools.append(button('Retry', () => render(doc))); if (doc.admin) tools.append(button('Choose another note', pick)); return;
    }
    if (read.kind === 'note') {
      head.firstChild.after(el('span', 'po-source', read.path.split('/').at(-1).replace(/\.md$/, '')));
      tools.append(button('Edit note', () => openPath(read.path)));
      if (doc.admin) tools.append(button('Unlink', () => source('unlink')));
    } else if (editable(read)) {
      const mode = el('div', 'po-mode');
      const reader = iconButton('book', 'Read', 'po-mode-btn'), writer = iconButton('edit', 'Edit', 'po-mode-btn');
      reader.classList.toggle('is-on', !editing); writer.classList.toggle('is-on', editing);
      reader.addEventListener('click', () => setMode(false)); writer.addEventListener('click', () => setMode(true));
      mode.append(reader, writer); tools.append(mode);
    }
    const empty = !editing && read.kind !== 'note' && !read.content?.trim();
    root.classList.toggle('is-empty', empty);
    if (empty) {
      root.append(el('p', 'po-placeholder', 'Nothing written yet — what is this plan for, and what does done look like?'));
      if (editable(read)) { const start = button('Write the Overview', () => setMode(true), 'g-secondary po-start'); start.prepend(gicon('edit')); root.append(start); }
      return;
    }
    const editor = el('div', 'po-document'); root.append(editor);
    const ctx = { vault: api.vault, getNotePath: () => read.path || '', getNotes: getFiles || (() => []), title: false,
      onOpenWikiLink: target => openPath(target), onOpenTag: () => {} };
    view = new EditorView({ parent: editor, state: EditorState.create({ doc: read.content || '', extensions: [
      markdownWithCode(), syntaxHighlighting(highlight), history(), keymap.of([...historyKeymap, ...defaultKeymap]), ...renderers(ctx),
      reading.of(!editing), EditorView.editable.of(editing), EditorState.readOnly.of(!editing),
      EditorView.lineWrapping, EditorView.updateListener.of(update => { if (update.docChanged) dirty = true; }),
    ] }) });
    if (!editing) return;
    // Below the text: the ways to keep it.
    const actions = el('div', 'po-actions');
    actions.append(button('Save', () => save(), 'g-primary'),
      ...(!inlineOnly ? [button('Save as a note…', async () => { if (dirty && !(await save({ stay: true }))) return; create(); }, 'g-secondary'),
      button('Use a note…', pick, 'g-secondary')] : []), el('span', 'g-spacer'),
      button('Discard changes', () => { dirty = false; editing = false; draw(read); }, 'g-link'));
    root.append(actions);
  }
  async function source(action, extra = {}) {
    const response = await api.boards.source({ operationId: crypto.randomUUID(), source: doc.source, expectedRevision: doc.revision, action, ...extra });
    dirty = false; adopted(response.board); await render(response.board);
  }
  async function pick() {
    const choices = await api.boards.notes();
    const dialog = el('dialog', 'pb-dialog'), label = el('h3', '', 'Choose the Overview note'), select = el('select', 'gd-select');
    select.setAttribute('aria-label', 'Bookmarked note');
    for (const n of choices.notes) { const o = el('option', '', n.path); o.value = n.id; select.append(o); }
    const use = button('Use note', async () => { await source('link', { note: select.value }); dialog.close(); }, 'g-primary'); use.disabled = !choices.notes.length;
    dialog.append(label, el('p', 'g-hint', choices.notes.length ? 'Choose a bookmarked note. It will remain editable in the vault.' : 'Bookmark a note in the vault tree, then choose it here.'), select, use, button('Cancel', () => dialog.close(), 'g-secondary'));
    dialog.addEventListener('close', () => dialog.remove()); host.append(dialog); dialog.showModal(); // outside the page a refresh redraws
  }
  function create() {
    const dialog = el('dialog', 'pb-dialog'), name = el('input', 'gd-date'); name.value = `${doc.title.replace(/[\/\\:*?"<>|]/g, '-')} Overview.md`; name.setAttribute('aria-label', 'Note filename');
    dialog.append(el('h3', '', 'Create an Overview note'), name, el('p', 'g-hint', 'The document will appear in the vault tree and Bookmarks.'),
      button('Create note', async () => { await source('create', { path: name.value }); dialog.close(); }, 'g-primary'), button('Cancel', () => dialog.close(), 'g-secondary'));
    dialog.addEventListener('close', () => dialog.remove()); host.append(dialog); dialog.showModal(); // outside the page a refresh redraws name.select();
  }
  return { render, get dirty() { return dirty; },
    // ⌘S saves and keeps the editor open.
    async flush() { if (dirty && view) await save({ stay: true }); },
    destroy() { generation++; view?.destroy(); },
  };
}
