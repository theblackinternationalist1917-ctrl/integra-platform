/*
 * The inline title: the note's name, set as its title above the text, and editable — type a
 * new name and press Enter to rename the note.
 *
 * A matching leading H1 shares this editing field, so there is one stable title while
 * typing. The H1 stays in the source and is updated when the file is renamed. Renaming
 * never overwrites another note.
 *
 * Renaming updates the links to the note, as Obsidian's "update internal links" does:
 * `[[Old]]`, `[[Old|label]]`, `[[Old#Heading]]` in every note that links here.
 */

import { StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

/*
 * The title lives inside the page, as a block widget at the top of the document, so it sits
 * under the page's ornament and lines up with the text. One input serves every note (there
 * is one editor); the widget only places it.
 */
let slot = null;
class TitleSlot extends WidgetType {
  eq() { return true; }
  toDOM() { return slot ?? document.createElement('span'); }
  ignoreEvent() { return true; }
}
export function titleSlot(getPath = () => '', isReading = () => false) {
  const place = state => {
    if (isReading(state)) return Decoration.none;
    const at = titleHeading(state.doc, getPath());
    // A matching H1 uses the same native field as a filename-only title. Its source stays
    // in the document, but typing a new name cannot change the editor's line geometry.
    const deco = at < 0
      ? Decoration.widget({ widget: new TitleSlot(), block: true, side: -1 }).range(0)
      : Decoration.replace({ widget: new TitleSlot(), block: true }).range(at, state.doc.lineAt(at).to);
    return Decoration.set([deco]);
  };
  return StateField.define({ create: place, update: (_deco, tr) => place(tr.state),
    provide: field => EditorView.decorations.from(field) });
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with every wikilink to `from` pointed at `to` instead, keeping labels and anchors. */
export function relink(text, from, to) {
  return text.replace(new RegExp(`(!?\\[\\[)${escape(from)}(?=[\\]|#])`, 'gi'), (_match, opening) => opening + to);
}

/**
 * Rename a file, and for a note point every link to it at the new name. Returns how many
 * notes were updated. Shared by the inline title and the file explorer.
 */
export async function renameWithLinks(api, from, to) {
  const isNote = /\.md$/i.test(from);
  const linking = isNote ? (await api.vault.backlinks(from).catch(() => [])) || [] : [];
  await api.vault.rename(from, to);
  const oldName = from.split('/').pop().replace(/\.md$/i, '');
  const newName = to.split('/').pop().replace(/\.md$/i, '');
  let updated = 0;
  if (oldName === newName) return updated;
  if (isNote) await api.quickNotes?.relink(oldName, newName).catch(() => {}); // the person's quick notes follow too
  for (const { path } of linking) {
    if (!path || path === from) continue;
    const { content } = await api.vault.read(path);
    const next = relink(content, oldName, newName);
    if (next !== content) { await api.vault.write(path, next); updated += 1; }
  }
  return updated;
}

/** The leading H1 that already supplies the file's title, after properties and blanks. */
export function titleHeading(doc, notePath) {
  if (!notePath) return -1;
  let n = 1;
  if (doc.line(n).text === '---') {
    n += 1;
    while (n <= doc.lines && doc.line(n).text !== '---') n += 1;
    n += 1;
  }
  while (n <= doc.lines && !doc.line(n).text.trim()) n += 1;
  if (n > doc.lines) return -1;
  const line = doc.line(n), match = /^#\s+(.+)$/.exec(line.text);
  const name = notePath.split('/').pop().replace(/\.md$/i, '');
  return match && match[1].replace(/\s+#+\s*$/, '').trim().toLowerCase() === name.toLowerCase() ? line.from : -1;
}

export function inlineTitle({ editor, api, getFiles, onRenamed, setStatus }) {
  // A textarea, not an input: a long name wraps onto further lines instead of scrolling sideways.
  const el = document.createElement('textarea');
  el.className = 'inline-title';
  el.rows = 1;
  el.spellcheck = false;
  el.setAttribute('aria-label', 'Note name');
  el.hidden = true;
  // The gap below the title belongs to a wrapper the editor measures, not to the field itself.
  slot = document.createElement('div');
  slot.className = 'inline-title-slot';
  slot.append(el);

  const titleOf = (path) => path.split('/').pop().replace(/\.md$/i, '');
  let editingPath = null;
  let pending = null;

  /** Reading shows the source heading; editing uses one stable native field. */
  const refresh = () => {
    if (!editor.isOpen) return;
    el.readOnly = Boolean(pending) || editor.reading || editor.canRename === false;
    if (document.activeElement === el && editingPath === editor.path) return;
    const title = titleOf(editor.path);
    el.value = title;
    el.hidden = editor.reading;
    editingPath = document.activeElement === el ? editor.path : null;
    fit();
    editor.view.requestMeasure();
  };

  const rename = async (from, draft) => {
    if (editor.reading || editor.canRename === false) { refresh(); return; }
    const sequence = editor.openSequence;
    const name = draft.trim().replace(/[\\/:]/g, '-').replace(/^\.+/, '');
    if (!from || !name || name === titleOf(from)) {
      if (from) el.value = titleOf(from);
      fit(); return;
    }
    const dir = from.includes('/') ? `${from.slice(0, from.lastIndexOf('/'))}/` : '';
    const to = `${dir}${name}.md`;
    if (getFiles().some((f) => f.path.toLowerCase() === to.toLowerCase())) {
      setStatus(`A note called “${name}” already exists`);
      el.value = titleOf(from);
      fit();
      return;
    }
    if (editor.path === from) await editor.flush();
    const updated = await renameWithLinks(api, from, to);
    if ((editor.path === from || editor.path === to) && editor.openSequence === sequence) {
      const at = titleHeading(editor.view.state.doc, from);
      if (at >= 0) {
        const line = editor.view.state.doc.lineAt(at);
        editor.view.dispatch({ changes: { from: line.from, to: line.to, insert: `# ${name}` } });
        await editor.flush();
      }
      await onRenamed(to);
    }
    setStatus(updated ? `Renamed, and updated links in ${updated} note${updated === 1 ? '' : 's'}` : 'Renamed');
  };

  /*
   * The field is as tall as its wrapped text, set from scrollHeight. Not `field-sizing: content`:
   * with that CodeMirror's height for this block widget came out a little off, and every click
   * below it landed that far from where it was aimed.
   */
  const fit = () => {
    if (!el.offsetWidth) return; // hidden, or not on the page yet
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    editor.view?.requestMeasure();
  };
  let width = 0;
  /*
   * The width is watched, not the height: a pane dragged, a panel opened or the window resized
   * moves the title onto different lines, and the height set below is only right for one width.
   *
   * It watches the host, not the slot, and that is the whole point. `fit()` changes the field's
   * height, which is what the slot's height follows — so an observer on the slot resizes the
   * element it is observing, and the browser reports "ResizeObserver loop completed with
   * undelivered notifications" as a renderer error, which the smokes treat as a failure because
   * it is one. The host is the scroller the editor sits in: its box is set by the pane, so
   * fitting never resizes it, and `slot.offsetWidth` below is still the width that matters.
   */
  new ResizeObserver(() => {
    if (slot.offsetWidth === width) return;
    width = slot.offsetWidth;
    fit();
  }).observe(editor.host);
  document.fonts?.ready.then(fit);
  window.addEventListener('integra:title-layout', () => { fit(); editor.view?.requestMeasure(); });
  window.addEventListener('integra:permissions-changed', refresh);

  // A pasted name may span lines; a note's name is one.
  el.addEventListener('input', () => {
    if (/[\r\n]/.test(el.value)) el.value = el.value.replace(/\s*[\r\n]+\s*/g, ' ');
    fit();
  });

  const commit = () => {
    if (pending) return pending;
    const from = editingPath;
    const draft = el.value;
    editingPath = null;
    el.readOnly = true;
    pending = rename(from, draft).catch(e => {
      if (editor.path === from) { el.value = titleOf(from); fit(); }
      setStatus(`Not renamed: ${e.message}`);
    }).finally(() => {
      pending = null; el.readOnly = editor.reading || editor.canRename === false; refresh();
    });
    return pending;
  };
  el.addEventListener('focus', () => { editingPath = editor.path; });
  el.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault(); event.stopPropagation();
      commit().then(() => editor.focus());
    }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      editingPath = null;
      el.value = titleOf(editor.path || ''); editor.focus(); fit();
    }
  });
  el.addEventListener('blur', () => { if (editingPath) commit(); });

  return { refresh, flush: () => pending || (editingPath ? commit() : Promise.resolve()),
    focus() { el.focus(); el.select(); }, hide: () => { el.hidden = true; } };
}
