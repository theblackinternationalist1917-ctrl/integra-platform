/*
 * Panes side by side, as Obsidian splits its centre: open a note to the right or left of the one
 * you are in, drag the divider, close either.
 *
 * There is one editor that edits — the toolbar, the inline title, the status bar, the assistant's
 * idea of "the open note" and a shared vault's live session all belong to it, and a shared vault
 * can only hold one note live at a time (collab.js). So rather than a second editing stack, the
 * pane you click is where that editor goes: its page moves into the pane, and the pane it left
 * shows the note it had, rendered as read, at the same scroll. Each pane keeps showing what it
 * showed; only where you can type changes.
 *
 * A file (a PDF, a picture, a Word document) in a pane you are not working in keeps its own
 * reader and is used in place — clicking it does not move the editor, so a PDF keeps its page.
 */

import { Editor } from './editor.js';
import { mediaViewer, opensInViewer } from './mediaView.js';
import { paneToolbar } from './paneToolbar.js';

const MIN = 240; // the narrowest a pane is dragged to
const nameOf = (path) => (path || '').split('/').pop().replace(/\.md$/i, '');
const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });

export function panes({ root, editor, viewer, tree, api, getNotes, emptyState }) {
  const live = { el: root.querySelector('.pane.is-live'), host: editor.host, path: null, live: true, viewer };
  const byEl = new Map([[live.el, live]]);
  const order = () => [...root.querySelectorAll(':scope > .pane')].map((el) => byEl.get(el));
  let busy = false, focused = live;
  const tools = paneToolbar({ root, slots: order, host: root.previousElementSibling });

  const openLive = (path) => (opensInViewer(path) ? tree.onOpenFile(path) : tree.onOpen(path));
  const scrollTo = (host, top) => requestAnimationFrame(() => { host.scrollTop = top; });

  // --- tabs -----------------------------------------------------------------------------------
  function tabFor(slot) {
    const tab = make('div', 'pane-tab');
    const close = make('button', 'pane-close', '×');
    Object.assign(close, { type: 'button', title: 'Close pane' });
    close.setAttribute('aria-label', 'Close pane');
    close.addEventListener('click', (event) => { event.stopPropagation(); closeSlot(slot); });
    tab.append(make('span', 'pane-name'), close);
    return tab;
  }
  const label = (slot) => {
    slot.tab.firstChild.textContent = nameOf(slot.path);
    slot.tab.title = slot.path || '';
  };
  live.tab = tabFor(live);
  live.el.prepend(live.tab);

  /** Dividers between neighbours, and the tabs shown only once there is more than one pane. */
  function layout() {
    root.querySelectorAll(':scope > .pane-divider').forEach((d) => d.remove());
    const slots = order();
    slots.slice(1).forEach((slot, i) => root.insertBefore(divider(slots[i], slot), slot.el));
    root.classList.toggle('is-split', slots.length > 1);
    tools.refresh();
    editor.view?.requestMeasure();
  }

  // The editor's page follows whatever the file list, a link or a citation opened.
  for (const name of ['onOpen', 'onOpenFile']) {
    const original = tree[name];
    tree[name] = async (path, ...rest) => {
      const result = await original(path, ...rest);
      if (name === 'onOpenFile' ? opensInViewer(path) : editor.path === path) { live.path = path; focused = live; label(live); }
      return result;
    };
  }
  new MutationObserver(() => { if (!emptyState.hidden) { live.path = null; label(live); } })
    .observe(emptyState, { attributes: true, attributeFilter: ['hidden'] });

  // --- read panes -----------------------------------------------------------------------------
  function makePassive() {
    const el = make('div', 'pane');
    const host = make('div', 'editor-host pane-host');
    const slot = { el, host, path: null, live: false };
    slot.editor = new Editor(host, { vault: api.vault, getNotes });
    slot.editor.setOptions(editor.options);
    slot.editor.setReading(true);
    slot.viewer = mediaViewer(host);
    slot.tab = tabFor(slot);
    el.append(slot.tab, host);
    byEl.set(el, slot);
    // Captured, so the click that moves the editor here is not also a click on the page below.
    el.addEventListener('pointerdown', (event) => {
      if (busy || event.button !== 0 || event.target.closest('.pane-close')) return;
      if (slot.path && opensInViewer(slot.path)) return; // a reader is used where it is
      event.preventDefault();
      event.stopPropagation();
      activate(slot);
    }, true);
    return slot;
  }

  async function show(slot, path, top = 0) {
    slot.path = path;
    label(slot);
    if (path && opensInViewer(path)) { slot.editor.close(); await slot.viewer.show(path); }
    else {
      slot.viewer.hide();
      if (!path || !(await slot.editor.open(path))) slot.editor.close();
    }
    scrollTo(slot.host, top);
  }

  function discard(slot) {
    slot.viewer.hide();
    slot.editor.view.destroy();
    byEl.delete(slot.el);
    slot.el.remove();
  }

  /** Trade places in the row: each pane keeps its spot on screen, the editor goes to `slot`'s. */
  function trade(a, b) {
    const mark = document.createComment('');
    a.el.replaceWith(mark);
    b.el.replaceWith(a.el);
    mark.replaceWith(b.el);
    [a.el.style.flexGrow, b.el.style.flexGrow] = [b.el.style.flexGrow, a.el.style.flexGrow];
  }

  /** Work in a read pane: the editor moves there, and the note it had stays where it was, as read. */
  async function activate(slot) {
    if (!live.path) { await replaceWith(slot); return; }
    busy = true;
    try {
      const from = live.path, fromTop = live.host.scrollTop, to = slot.path, toTop = slot.host.scrollTop;
      await editor.flush();
      trade(live, slot);
      layout();
      await show(slot, from, fromTop);
      await openLive(to);
      scrollTo(live.host, toTop);
      editor.focus();
    } finally { busy = false; }
  }

  /** The editor takes over `slot`'s place and file, and `slot` goes. */
  async function replaceWith(slot) {
    busy = true;
    try {
      const path = slot.path, top = slot.host.scrollTop;
      live.el.style.flexGrow = '';
      slot.el.replaceWith(live.el);
      discard(slot);
      layout();
      if (path) { await openLive(path); scrollTo(live.host, top); }
    } finally { busy = false; }
  }

  // --- opening and closing --------------------------------------------------------------------
  /** Open `path` in a new pane on `side` of the one being worked in, and work there. */
  async function openBeside(path, side = 'right') {
    if (busy) return;
    if (!live.path) { await openLive(path); return; }
    busy = true;
    try {
      const slot = makePassive();
      // The note open now stays on screen where it is; the editor moves to the new side.
      if (side === 'left') live.el.after(slot.el); else live.el.before(slot.el);
      for (const s of order()) s.el.style.flexGrow = '';
      layout();
      await show(slot, live.path, live.host.scrollTop);
      await openLive(path);
      editor.focus(); // the read pane took the focus as it opened; ⌘W belongs to the new one
    } finally { busy = false; }
  }

  function closeSlot(slot) {
    const slots = order();
    if (slots.length < 2 || busy) return false;
    if (!slot.live) { discard(slot); layout(); return true; }
    const at = slots.indexOf(live);
    replaceWith(slots[at + 1] || slots[at - 1]);
    return true;
  }

  /** ⌘W: the pane holding the focus, else the one being worked in. False with one pane. */
  function closeActive() {
    const slots = order();
    if (slots.length < 2) return false;
    return closeSlot(slots.find((s) => !s.live && s.el.contains(document.activeElement)) || tools.active || live);
  }

  // --- keeping read panes current ---------------------------------------------------------------
  let timer = null;
  api.vault.onChanged(() => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      for (const slot of order()) {
        if (slot.live || !slot.path || opensInViewer(slot.path)) continue;
        const note = await api.vault.read(slot.path).catch(() => null);
        if (!note) { discard(slot); layout(); continue; }
        if (note.content === slot.editor.value) continue;
        const top = slot.host.scrollTop;
        slot.editor.setContent(note.content);
        scrollTo(slot.host, top);
      }
    }, 250);
  });
  window.addEventListener('integra:editor-options', (event) => {
    for (const slot of order()) if (!slot.live) slot.editor.setOptions(event.detail);
  });

  function followMove(from, to) {
    for (const slot of order()) {
      if (!slot.path || !(slot.path === from || slot.path.startsWith(`${from}/`))) continue;
      slot.path = to ? to + slot.path.slice(from.length) : slot.path;
      if (!slot.live) { slot.editor.followMove(from, to); slot.viewer.followMove(from, to); }
      label(slot);
    }
  }

  /** Back to one pane: another vault is opening, and these notes are not in it. */
  function reset() {
    for (const slot of order()) if (!slot.live) discard(slot);
    live.el.style.flexGrow = '';
    layout();
  }

  // --- divider ----------------------------------------------------------------------------------
  function divider(a, b) {
    const line = make('div', 'pane-divider');
    line.setAttribute('role', 'separator');
    line.setAttribute('aria-orientation', 'vertical');
    line.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      line.setPointerCapture(event.pointerId);
      // Grow factors as widths, so dragging one divider moves only its two neighbours.
      // Measured all at once before any is set: setting one first squeezes the next to nothing.
      const widths = order().map((s) => [s, s.el.getBoundingClientRect().width]);
      for (const [s, width] of widths) s.el.style.flexGrow = String(width);
      const wa = a.el.getBoundingClientRect().width, total = wa + b.el.getBoundingClientRect().width;
      const x0 = event.clientX;
      document.body.dataset.resizing = 'true';
      line.dataset.dragging = 'true';
      const move = (ev) => {
        const next = Math.min(total - MIN, Math.max(MIN, wa + ev.clientX - x0));
        a.el.style.flexGrow = String(next);
        b.el.style.flexGrow = String(total - next);
      };
      const up = () => {
        line.removeEventListener('pointermove', move);
        delete document.body.dataset.resizing;
        delete line.dataset.dragging;
        editor.view?.requestMeasure();
      };
      line.addEventListener('pointermove', move);
      line.addEventListener('pointerup', up, { once: true });
    });
    line.addEventListener('dblclick', () => { for (const s of order()) s.el.style.flexGrow = ''; });
    return line;
  }

  // --- dragging a file to a pane's edge ---------------------------------------------------------
  const PATHS = 'application/x-integra-paths';
  const clearDrop = () => root.querySelectorAll('.pane[data-drop]').forEach((el) => delete el.dataset.drop);
  /** The edge of the pane under the pointer, if it is near one. The middle is left to the page. */
  const edgeAt = (event) => {
    const el = event.target.closest?.('.pane');
    if (!el || !event.dataTransfer?.types.includes(PATHS)) return null;
    const box = el.getBoundingClientRect(), band = Math.min(120, box.width * 0.25);
    const side = event.clientX < box.left + band ? 'left' : event.clientX > box.right - band ? 'right' : null;
    return side && { el, side };
  };
  root.addEventListener('dragover', (event) => {
    const edge = edgeAt(event);
    clearDrop();
    if (!edge) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    edge.el.dataset.drop = edge.side;
  }, true);
  root.addEventListener('dragleave', (event) => { if (!root.contains(event.relatedTarget)) clearDrop(); });
  root.addEventListener('drop', async (event) => {
    const edge = edgeAt(event);
    clearDrop();
    if (!edge) return;
    event.preventDefault();
    event.stopPropagation();
    const [path] = JSON.parse(event.dataTransfer.getData(PATHS) || '[]');
    if (!path || !(opensInViewer(path) || getNotes().some((n) => n.path === path))) return;
    const slot = byEl.get(edge.el);
    if (slot && !slot.live && slot.path && !opensInViewer(slot.path)) await activate(slot);
    await openBeside(path, edge.side);
  }, true);

  const focusPane = event => {
    const slot = byEl.get(event.target.closest?.('.pane'));
    if (slot) focused = slot;
  };
  root.addEventListener('pointerdown', focusPane, true);
  root.addEventListener('focusin', focusPane);
  layout();
  tree.openBeside = openBeside;
  return { openBeside, closeActive, followMove, reset,
    get currentPath() { const slot = byEl.has(focused.el) ? focused : live; return slot.live ? (editor.isOpen ? editor.path : tree.activePath) : slot.path; },
    get focusedViewer() { return (tools.active || live).viewer; },
    saveAll: () => Promise.all(order().map(s => s.viewer.save())),
  };
}
