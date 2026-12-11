/*
 * Quick notes, one of the assistant panel's pages (activity.js), in every vault; a shared vault
 * has Community (communitySetup.js) beside it. They are personal and never shared (quickNotes.css).
 *
 * + writes a new note in place; it saves as you type (quickNotes.js in main), and before the window
 * closes. Cards are one height closed; a longer note opens and closes where it is clicked. A note is
 * written in by its pencil, a double-click, or a click when it already shows whole; one left empty
 * is let go. Right-click: Edit, Delete. The order is
 * yours: drag a note into place, or choose newest, oldest, recently edited or A–Z from the sort
 * button. The list never re-sorts under the note being written.
 */
import { bookmarkButton, bookmarkKey, registerBookmarkOpener } from './bookmarks.js';
import { el, icon } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { renderMarkdown } from './chatMarkdown.js';
import { decorateRefs } from './refs.js';
import { calm } from './reveal.js';
import { plainError as clean } from './dom.js';
import { centreViews } from './centreViews.js';

const SAVE_MS = 500;
const ORDERS = [['custom', 'Your order (drag to arrange)'], ['newest', 'Newest first'], ['oldest', 'Oldest first'],
  ['edited', 'Recently edited'], ['title', 'A–Z']];
const stamp = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function quickNotesView({ api, setStatus = () => {} }) {
  const root = el('div', 'qn');
  const list = el('div', 'qn-list');
  root.append(list);
  const add = el('button', 'qn-tool');
  add.type = 'button'; add.title = 'New quick note'; add.setAttribute('aria-label', 'New quick note');
  add.append(icon('plus'));
  const sortButton = el('button', 'qn-tool');
  sortButton.type = 'button'; sortButton.title = 'Order'; sortButton.setAttribute('aria-label', 'Order of quick notes');
  sortButton.append(icon('sort'));
  const action = el('div', 'qn-actions');
  action.append(sortButton, add);

  let state = { notes: [], sort: 'custom' };
  const expanded = new Set(); // notes shown whole; the rest sit as cards of one height
  let editing = null; // { id, area, timer, saving } — the note being written
  let dragged = null;

  async function persist(entry) {
    clearTimeout(entry.timer); entry.timer = null;
    const text = entry.area.value;
    if (!entry.id && !text.trim()) return;
    entry.saving = (entry.saving || Promise.resolve()).then(async () => {
      const out = await api.quickNotes.save(entry.id, text);
      entry.id = out.id; state = out;
      if (entry.pinned) window.dispatchEvent(new Event('integra:quick-notes-changed'));
    }).catch((e) => setStatus(clean(e)));
    return entry.saving;
  }

  async function stopEditing() {
    const entry = editing;
    if (!entry) return;
    editing = null;
    await persist(entry);
    await entry.saving;
    if (entry.id && !entry.area.value.trim()) await remove(entry.id);
    draw();
  }

  async function remove(id) {
    try {
      state = await api.quickNotes.remove(id);
      window.dispatchEvent(new Event('integra:quick-notes-changed'));
    } catch (e) { setStatus(clean(e)); }
  }

  function edit(note, card) {
    if (editing) return;
    const area = el('textarea', 'qn-input');
    area.value = note?.text || '';
    area.placeholder = 'Write a quick note…';
    area.setAttribute('aria-label', 'Quick note');
    const entry = { id: note?.id || null, pinned: Boolean(note?.pin), area, timer: null };
    editing = entry;
    const fit = () => { area.style.height = 'auto'; area.style.height = `${Math.min(area.scrollHeight, 420)}px`; };
    area.addEventListener('input', () => { fit(); clearTimeout(entry.timer); entry.timer = setTimeout(() => persist(entry), SAVE_MS); });
    area.addEventListener('blur', () => stopEditing());
    area.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); area.blur(); } });
    card.replaceChildren(area);
    card.classList.add('is-editing');
    card.draggable = false;
    requestAnimationFrame(() => { fit(); area.focus(); area.setSelectionRange(area.value.length, area.value.length); });
  }

  /** Shown whole, or back to the card's one height, the height sliding between the two. */
  function toggle(node, clip, id) {
    const from = clip.getBoundingClientRect().height;
    const on = node.classList.toggle('is-expanded');
    if (on) expanded.add(id); else expanded.delete(id);
    const to = on ? clip.scrollHeight : clip.getBoundingClientRect().height;
    node.querySelector('.qn-toggle')?.setAttribute('aria-expanded', String(on));
    if (!calm()) clip.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 260, easing: 'cubic-bezier(0.22, 0.8, 0.2, 1)' });
  }

  function card(note) {
    const node = el('div', `qn-card${expanded.has(note.id) ? ' is-expanded' : ''}`);
    node.dataset.id = note.id;
    node.draggable = true;
    const clip = el('div', 'qn-clip');
    const body = el('div', 'qn-text md');
    renderMarkdown(body, note.text);
    decorateRefs(body, api).then(measure);
    clip.append(body);
    const foot = el('div', 'qn-foot');
    const more = el('button', 'qn-toggle');
    more.type = 'button'; more.title = 'Show all'; more.setAttribute('aria-label', 'Show all of this note'); more.setAttribute('aria-expanded', String(expanded.has(note.id)));
    more.append(icon('forward'));
    const pen = el('button', 'qn-edit');
    pen.type = 'button'; pen.title = 'Edit'; pen.setAttribute('aria-label', 'Edit this note');
    pen.append(icon('pencil'));
    foot.append(bookmarkButton(() => ({ path: bookmarkKey('quicknote', note.id), title: note.text.split('\n').find(line => line.trim())?.replace(/^#+\s*/, '').slice(0, 120) || 'Quick note' }), { note: true }));
    foot.append(el('div', 'qn-meta', note.updated > note.created + 1000 ? `Edited ${stamp(note.updated)}` : stamp(note.created)));
    if (note.pin) {
      const star = el('button', 'qn-atlas');
      star.type = 'button'; star.title = 'Show on Atlas'; star.setAttribute('aria-label', star.title);
      star.append(icon('star'));
      star.addEventListener('click', () => centreViews.get('atlas')?.reveal(note.pin.path, `pin=${note.id}`));
      const trash = el('button', 'qn-delete');
      trash.type = 'button'; trash.title = 'Delete quick note'; trash.setAttribute('aria-label', trash.title);
      trash.append(icon('trash'));
      trash.addEventListener('click', async () => { await remove(note.id); draw(); });
      foot.append(star, trash);
    }
    foot.append(pen, more);
    node.append(clip, foot);
    // A long note opens and closes where it is clicked; one that already shows whole is written in.
    node.addEventListener('click', (e) => {
      if (e.target.closest('a, .bookmark-seal, .qn-atlas, .qn-delete')) return;
      if (e.target.closest('.qn-edit')) { edit(note, node); return; }
      if (node.classList.contains('is-long')) toggle(node, clip, note.id); else edit(note, node);
    });
    node.addEventListener('dblclick', (e) => { if (!e.target.closest('a, button')) { e.preventDefault(); edit(note, node); } });
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      menu(e.clientX, e.clientY, [
        { label: 'Edit', run: () => edit(note, node) },
        '-',
        { label: 'Delete', danger: true, run: async () => { await remove(note.id); draw(); } },
      ]);
    });
    // Dragging into place: before or after the note under the pointer — above or below it in the
    // panel's one column, left or right of it in the expanded view's rows of cards; the order becomes yours.
    node.addEventListener('dragstart', (e) => { dragged = note.id; node.classList.add('is-dragged'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
    node.addEventListener('dragend', () => { dragged = null; node.classList.remove('is-dragged'); clearMarks(); });
    node.addEventListener('dragover', (e) => {
      if (!dragged || dragged === note.id) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      const after = inRows() ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
      clearMarks(); node.classList.add(after ? 'is-drop-after' : 'is-drop-before');
    });
    node.addEventListener('drop', async (e) => {
      e.preventDefault();
      const below = node.classList.contains('is-drop-after');
      clearMarks();
      if (!dragged || dragged === note.id) return;
      const ids = state.notes.map((n) => n.id).filter((id) => id !== dragged);
      ids.splice(ids.indexOf(note.id) + (below ? 1 : 0), 0, dragged);
      const before = positions();
      state = { notes: ids.map((id) => state.notes.find((n) => n.id === id)), sort: 'custom' };
      draw(before);
      try { state = await api.quickNotes.arrange(ids); } catch (err) { setStatus(clean(err)); refresh(); }
    });
    return node;
  }

  /** The one height every card has closed (quickNotes.css `--qn-closed`), read from the stylesheet. */
  const collapsedHeight = (node) => parseFloat(getComputedStyle(node).getPropertyValue('--qn-closed')) || 0;
  const clearMarks = () => { for (const n of list.querySelectorAll('.is-drop-before, .is-drop-after')) n.classList.remove('is-drop-before', 'is-drop-after'); };
  const positions = () => new Map([...list.querySelectorAll('.qn-card')].map((n) => { const r = n.getBoundingClientRect(); return [n.dataset.id, { x: r.left, y: r.top }]; }));
  /** Whether the cards stand in rows (the expanded view's grid, quickNotes.css) rather than one column. */
  const inRows = () => getComputedStyle(list).gridTemplateColumns.trim().split(/\s+/).length > 1;

  /** Which notes run past a card's height: those get the fade and the open/close control. */
  function measure() {
    for (const node of list.querySelectorAll('.qn-card:not(.is-editing)')) {
      const text = node.querySelector('.qn-text'), clip = node.querySelector('.qn-clip');
      node.classList.toggle('is-long', node.classList.contains('is-expanded') ? text.scrollHeight > collapsedHeight(node) + 2 : text.scrollHeight > clip.clientHeight + 2);
    }
  }
  // The cards change width with the panel (and height closed, expanded), so what runs past them is measured again.
  const resized = new ResizeObserver(() => measure());
  resized.observe(list);

  /** The notes as they stand; `before` (where each card was, by id) slides moved cards from there. */
  function draw(before = null) {
    if (editing) return; // never re-sort under the note being written
    if (!state.notes.length) {
      const empty = el('div', 'hx-empty qn-empty');
      empty.append(el('p', null, 'No quick notes yet'),
        el('small', null, 'Press + to write one. They stay beside this vault, on this computer, in the order you choose.'));
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...state.notes.map(card));
    measure();
    if (!before || calm()) return;
    for (const node of list.querySelectorAll('.qn-card')) {
      const was = before.get(node.dataset.id), r = node.getBoundingClientRect();
      const [dx, dy] = was ? [was.x - r.left, was.y - r.top] : [0, 0];
      if (dx || dy) node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.22, 0.8, 0.2, 1)' });
    }
  }

  async function refresh() {
    if (editing) return;
    try { state = await api.quickNotes.list(); } catch (e) { setStatus(clean(e)); }
    draw();
  }
  window.addEventListener('integra:quick-notes-changed', refresh);

  add.addEventListener('click', async () => {
    if (editing) await stopEditing();
    const node = el('div', 'qn-card is-new');
    list.querySelector('.qn-empty')?.remove();
    list.prepend(node);
    edit(null, node);
  });
  sortButton.addEventListener('click', () => {
    const r = sortButton.getBoundingClientRect();
    menu(r.left, r.bottom + 4, ORDERS.map(([value, label]) => ({ label, checked: state.sort === value, run: async () => {
      if (editing) await stopEditing();
      const before = positions();
      try { state = await api.quickNotes.sort(value); draw(before); } catch (e) { setStatus(clean(e)); }
    } })));
  });
  // A note being written is saved before the window closes (closeFlush.js).
  const offFlush = window.integra.app?.onFlush(async () => { if (editing) { await persist(editing); await editing?.saving; } });

  return { el: root, action, refresh, async reveal(id) {
    if (editing) await stopEditing();
    await refresh();
    const note = state.notes.find(note => note.id === id);
    if (!note) { setStatus('That quick note is no longer available'); return; }
    expanded.add(id); draw();
    const node = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
    node?.scrollIntoView({ block: 'nearest' });
    if (node) { node.tabIndex = -1; node.focus(); }
  }, destroy: () => { window.removeEventListener('integra:quick-notes-changed', refresh); offFlush?.(); resized.disconnect(); if (editing) persist(editing); } };
}

/** Registers the page; `sync()` after every vault change shows its button in any open vault (a shared vault has Chat beside it). */
export function quickNotesSetup({ api, pages, collab, setStatus }) {
  const button = document.getElementById('view-notes');
  registerBookmarkOpener('quicknote', async id => {
    if (pages.page !== 'notes') pages.show('notes');
    document.getElementById('panel-right').dataset.open = 'true';
    await pages.reveal?.(id);
  });
  if (!api.quickNotes || !button) return { sync() {} };
  pages.register('notes', { title: 'Quick notes', make: () => quickNotesView({ api, setStatus }) });
  return {
    sync() {
      const open = Boolean(collab.state?.open);
      button.classList.toggle('is-away', !open);
      button.tabIndex = open ? 0 : -1;
      if (!open && pages.page === 'notes') pages.close();
    },
  };
}
