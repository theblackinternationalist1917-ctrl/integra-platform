/*
 * The file explorer: the vault as a Finder-like view over the space the editor and the
 * assistant share, toggled from the Files header (or ⌘⇧B). The note underneath stays open.
 *
 * What a standard explorer does — back, forward, up, a path you can click, grid and list,
 * sorting, filtering, multi-select, rename, duplicate, move by dragging, import by dropping
 * from Finder, trash, undo, a preview pane, keyboard throughout — adjusted to a vault: notes
 * are shown by title with the start of their text, opening a note opens it in the editor,
 * renaming one updates the links to it, and pictures, PDFs, recordings and films preview in
 * place. Actions live in explorerActions.js; the pieces of DOM in explorerItems.js.
 *
 * Motion is part of the design rather than decoration: the view grows out of the Files
 * panel, a folder's contents arrive from the side you went (in from the right, back from the
 * left) with a short stagger, and the preview pane glides. All of it stands down under
 * reduced motion.
 */

import { icon, el, card, row, typeOf, displayName, kindLabel, bytes, plainExcerpt } from './explorerItems.js';
import { previewPane } from './explorerPreview.js';
import { attachActions, dismissMenu } from './explorerActions.js';
import { opensInViewer } from './mediaView.js';
import { formatCombo } from './keys.js';
import { calm } from './reveal.js';

const store = {
  get: (k, d) => { try { return localStorage.getItem(`integra:explorer:${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`integra:explorer:${k}`, v); } catch { /* this session only */ } },
};
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

export function fileExplorer(deps) {
  const { host, leftPanel, api } = deps;
  const shortcut = value => formatCombo(value, api.platform);
  const state = {
    nodes: [], cwd: '', back: [], fwd: [], filter: '', selected: new Set(), anchor: null, focus: null,
    view: store.get('view', 'grid'), sort: store.get('sort', 'name'), dir: Number(store.get('dir', 1)),
    preview: store.get('preview', '1') === '1', open: false, excerpts: new Map(),
  };

  // --- frame -----------------------------------------------------------------------------
  const root = el('section', 'explorer');
  root.hidden = true;
  root.setAttribute('aria-label', 'File explorer');
  const button = (name, label, onClick, extra = '') => {
    const b = el('button', `ex-btn ${extra}`.trim());
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(name));
    b.addEventListener('click', onClick);
    return b;
  };
  const backBtn = button('back', `Back — ${shortcut('ctrl+[')}`, () => history(-1));
  const fwdBtn = button('forward', `Forward — ${shortcut('ctrl+]')}`, () => history(1));
  const upBtn = button('up', `Enclosing folder — ${shortcut('ctrl+arrowup')}`, () => up());
  upBtn.dataset.drop = 'up';
  const crumbs = el('nav', 'ex-crumbs');
  const search = el('label', 'ex-search');
  const filterInput = el('input');
  filterInput.type = 'search';
  filterInput.placeholder = 'Filter this folder and below';
  filterInput.spellcheck = false;
  search.append(icon('search'), filterInput);
  const gridBtn = button('grid', 'Icons', () => setView('grid'), 'ex-seg');
  const listBtn = button('list', 'List', () => setView('list'), 'ex-seg');
  const seg = el('div', 'ex-segmented');
  seg.append(gridBtn, listBtn);
  const sortBtn = button('sort', 'Sort', (e) => actions.sortMenu(e.currentTarget));
  const noteBtn = button('newNote', 'New note here', () => actions.newNote());
  const folderBtn = button('newFolder', `New folder — ${shortcut('ctrl+shift+n')}`, () => actions.newFolder());
  const previewBtn = button('preview', 'Preview — Space', () => setPreview(!state.preview));
  const closeBtn = button('close', 'Close — Esc', () => close(), 'ex-close');
  const bar = el('header', 'ex-bar');
  const nav = el('div', 'ex-nav');
  nav.append(backBtn, fwdBtn, upBtn);
  const tools = el('div', 'ex-tools');
  tools.append(search, seg, sortBtn, noteBtn, folderBtn, previewBtn, closeBtn);
  bar.append(nav, crumbs, tools);

  const content = el('div', 'ex-content');
  content.tabIndex = 0;
  content.setAttribute('role', 'listbox');
  content.setAttribute('aria-multiselectable', 'true');
  const pane = el('aside', 'ex-preview');
  const main = el('div', 'ex-main');
  main.append(content, pane);
  const status = el('footer', 'ex-status');
  root.append(bar, main, status);
  host.append(root);

  // --- data ------------------------------------------------------------------------------
  const hideMedia = () => store.get('media', '0') !== '1';
  function dirNode(path, nodes = state.nodes) {
    if (!path) return { kind: 'dir', path: '', name: deps.vaultName(), children: nodes };
    for (const n of nodes) {
      if (n.kind !== 'dir') continue;
      if (n.path === path) return n;
      if (path.startsWith(`${n.path}/`)) return dirNode(path, n.children || []);
    }
    return null;
  }
  const visible = (n) => !(hideMedia() && n.kind === 'dir' && n.path === api.vault.mediaDir);
  function walk(nodes, out = []) {
    for (const n of nodes.filter(visible)) { out.push(n); if (n.kind === 'dir') walk(n.children || [], out); }
    return out;
  }
  const KEYS = {
    name: (n) => displayName(n).toLowerCase(),
    modified: (n) => n.mtimeMs || 0,
    created: (n) => n.birthtimeMs || 0,
    size: (n) => (n.kind === 'dir' ? (n.children || []).length : n.size || 0),
    kind: (n) => kindLabel(n),
  };
  /** The items on screen: this folder, or with a filter, everything below it that matches. */
  function items() {
    const here = dirNode(state.cwd)?.children || [];
    const q = state.filter.trim().toLowerCase();
    const list = q ? walk(here).filter((n) => displayName(n).toLowerCase().includes(q)) : here.filter(visible);
    const key = KEYS[state.sort] || KEYS.name;
    return [...list].sort((a, b) => {
      // Folders first, as every explorer does, whatever the order asked for.
      if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
      const x = key(a); const y = key(b);
      return (x < y ? -1 : x > y ? 1 : displayName(a).localeCompare(displayName(b))) * state.dir;
    });
  }
  let byPath = new Map();
  const indexNodes = () => { byPath = new Map(walk(state.nodes).map((node) => [node.path, node])); };
  const find = (path) => byPath.get(path);

  async function reload({ draw = true } = {}) {
    state.nodes = await api.vault.tree();
    indexNodes();
    if (!dirNode(state.cwd)) state.cwd = '';
    for (const p of [...state.selected]) if (!byPath.has(p)) state.selected.delete(p);
    // Not while a name is being typed: the vault reports the new folder that is being named,
    // and redrawing would take the field out from under the typing. The rename redraws after.
    if (content.querySelector('.ex-rename')) return;
    if (draw) render(null);
  }

  // --- render ----------------------------------------------------------------------------
  function renderCrumbs() {
    const parts = state.cwd ? state.cwd.split('/') : [];
    const trail = [{ path: '', name: deps.vaultName() }, ...parts.map((p, i) => ({ path: parts.slice(0, i + 1).join('/'), name: p }))];
    crumbs.replaceChildren(...trail.flatMap((c, i) => {
      const b = el('button', `ex-crumb${i === trail.length - 1 ? ' is-here' : ''}`, c.name);
      b.type = 'button';
      b.dataset.drop = c.path;
      b.dataset.dropDir = 'true';
      b.addEventListener('click', () => go(c.path));
      return i ? [el('span', 'ex-crumb-sep', '›'), b] : [b];
    }));
    backBtn.disabled = !state.back.length;
    fwdBtn.disabled = !state.fwd.length;
    upBtn.disabled = !state.cwd;
  }

  let observer = null;
  /** Fill in the first lines of each note card as it scrolls into view. */
  function watchExcerpts() {
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const path = entry.target.dataset.path;
        const node = find(path);
        const slot = entry.target.querySelector('.ex-excerpt');
        const cached = state.excerpts.get(path);
        if (cached && cached.at === node?.mtimeMs) { slot.textContent = cached.text; continue; }
        api.vault.read(path).then(({ content: text }) => {
          // A note of diagrams or code has no prose to show; its headings say what it is.
          const heads = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim()).join(' · ');
          const value = plainExcerpt(text) || heads || (text.trim() ? 'No text — code or embeds only' : 'Empty note');
          state.excerpts.set(path, { at: node?.mtimeMs, text: value });
          slot.textContent = value;
        }).catch(() => {});
      }
    }, { root: content });
    for (const c of content.querySelectorAll('.ex-card.ex-note')) observer.observe(c);
  }

  /**
   * Draw the current folder. `motion` is where the new contents come from: 'in' (from the
   * right), 'out' (from the left), 'fade', or null for an update in place.
   */
  function render(motion) {
    renderCrumbs();
    const list = items();
    let body;
    if (state.view === 'list') {
      body = el('div', 'ex-list');
      const head = el('div', 'ex-row ex-head');
      for (const [key, label, cls] of [['name', 'Name', 'name'], ['modified', 'Modified', 'date'], ['size', 'Size', 'size'], ['kind', 'Kind', 'kind']]) {
        const h = el('button', `ex-col ex-col-${cls}${state.sort === key ? ` is-sorted ${state.dir < 0 ? 'is-desc' : ''}` : ''}`, label);
        h.type = 'button';
        h.addEventListener('click', () => setSort(key, state.sort === key ? -state.dir : 1));
        head.append(h);
      }
      body.append(head, ...list.map(row));
    } else {
      body = el('div', 'ex-grid');
      body.append(...list.map(card));
    }
    if (state.filter) for (const item of body.querySelectorAll('.ex-item')) {
      const where = item.dataset.path.split('/').slice(0, -1).join(' › ');
      if (where) item.title = where;
    }
    if (!list.length) {
      const empty = el('div', 'ex-empty');
      empty.append(icon(state.filter ? 'search' : 'folder', 'ex-icon ex-icon-large'),
        el('p', null, state.filter ? `Nothing here matches “${state.filter}”` : 'This folder is empty'),
        el('small', null, state.filter ? 'The filter looks in this folder and every folder inside it.' : 'Drop files from your file manager here, or make a new note.'));
      body.append(empty);
    }
    content.replaceChildren(body);
    paintSelection(list);
    watchExcerpts();
    renderPreview();
    if (motion && !calm()) {
      const dx = motion === 'in' ? 28 : motion === 'out' ? -28 : 0;
      body.animate([{ opacity: 0, transform: `translateX(${dx}px)` }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
      [...body.querySelectorAll('.ex-item:not(.ex-head)')].slice(0, 24).forEach((item, i) => {
        item.animate([{ opacity: 0, transform: 'translateY(8px) scale(0.98)' }, { opacity: 1, transform: 'none' }],
          { duration: 300, delay: 40 + i * 14, easing: EASE, fill: 'backwards' });
      });
    }
  }

  function paintSelection(list = items()) {
    for (const item of content.querySelectorAll('.ex-item[data-path]')) {
      const on = state.selected.has(item.dataset.path);
      item.classList.toggle('is-selected', on);
      item.classList.toggle('is-focus', item.dataset.path === state.focus);
      item.setAttribute('aria-selected', String(on));
    }
    const chosen = list.filter((n) => state.selected.has(n.path));
    const size = chosen.reduce((sum, n) => sum + (n.kind === 'dir' ? 0 : n.size || 0), 0);
    status.textContent = `${list.length} item${list.length === 1 ? '' : 's'}`
      + (chosen.length ? ` · ${chosen.length} selected${size ? ` · ${bytes(size)}` : ''}` : '')
      + (state.filter ? ` · filtered by “${state.filter}”` : '');
  }

  /** The preview pane (explorerPreview.js): the one selected thing, or this folder. */
  function renderPreview() {
    main.classList.toggle('has-preview', state.preview);
    pane.inert = !state.preview;
    previewBtn.classList.toggle('is-on', state.preview);
    if (!state.preview) return;
    const chosen = [...state.selected].map(find).filter(Boolean);
    const node = chosen.length === 1 ? chosen[0] : chosen.length ? null : dirNode(state.cwd);
    previewPane(pane, { node, count: chosen.length, api, vaultName: deps.vaultName() });
  }

  // --- navigation --------------------------------------------------------------------------
  function go(path, motion = 'in', record = true) {
    if (path === state.cwd && !state.filter) return;
    if (record) { state.back.push(state.cwd); state.fwd = []; }
    state.cwd = path;
    state.filter = '';
    filterInput.value = '';
    state.selected.clear();
    state.focus = null;
    render(motion);
    content.focus({ preventScroll: true });
  }
  function history(step) {
    const from = step < 0 ? state.back : state.fwd;
    const to = step < 0 ? state.fwd : state.back;
    if (!from.length) return;
    to.push(state.cwd);
    go(from.pop(), step < 0 ? 'out' : 'in', false);
  }
  function up() {
    if (!state.cwd) return;
    const child = state.cwd;
    go(state.cwd.split('/').slice(0, -1).join('/'), 'out');
    select([child]);
  }
  function select(paths, focus = paths.at(-1)) {
    state.selected = new Set(paths);
    state.focus = focus ?? null;
    state.anchor = focus ?? null;
    paintSelection();
    renderPreview();
    content.querySelector(`.ex-item[data-path="${CSS.escape(focus || '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  function setView(view) {
    if (view === state.view) return;
    state.view = view;
    store.set('view', view);
    gridBtn.classList.toggle('is-on', view === 'grid');
    listBtn.classList.toggle('is-on', view === 'list');
    render('fade');
  }
  function setSort(key, dir = 1) {
    state.sort = key;
    state.dir = dir;
    store.set('sort', key);
    store.set('dir', String(dir));
    render('fade');
  }
  function setPreview(on) {
    state.preview = on;
    store.set('preview', on ? '1' : '0');
    renderPreview();
  }
  filterInput.addEventListener('input', () => { state.filter = filterInput.value; state.selected.clear(); render(null); });
  gridBtn.classList.toggle('is-on', state.view === 'grid');
  listBtn.classList.toggle('is-on', state.view === 'list');

  /** Open an item: a folder is entered, a note opens in the editor, media in the viewer. */
  function openItem(path) {
    const node = find(path);
    if (!node) return;
    if (node.kind === 'dir') { go(path, 'in'); return; }
    if (typeOf(node) === 'note') { close(); deps.openNote(path); return; }
    if (opensInViewer(path)) { close(); deps.openFile(path); return; }
    api.vault.openExternal(path).catch((e) => deps.setStatus(`Could not open: ${e.message}`));
  }

  // --- open and close ----------------------------------------------------------------------
  let release = null;
  function place() {
    const left = leftPanel.dataset.open === 'true' ? leftPanel.getBoundingClientRect().right - host.getBoundingClientRect().left : 0;
    root.style.left = `${Math.max(0, left)}px`;
  }
  const resize = new ResizeObserver(() => state.open && place());
  resize.observe(leftPanel);

  async function open(dir) {
    if (!state.open) {
      state.open = true;
      place();
      root.hidden = false;
      deps.onVisibility?.(true);
      // Escape backs out one thing at a time: a menu, a rename, the filter, the selection,
      // and only then the explorer itself.
      release = deps.keymap.pushEscape(() => {
        const active = document.activeElement;
        if (dismissMenu()) return;
        if (active?.classList.contains('ex-rename')) { active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return; }
        if (active === filterInput && filterInput.value) {
          filterInput.value = '';
          filterInput.dispatchEvent(new Event('input'));
          content.focus();
          return;
        }
        if (state.selected.size) select([]); else close();
      });
      if (!calm()) {
        root.animate([{ opacity: 0, transform: 'translateX(-18px) scale(0.985)' },
          { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE });
      }
    }
    await reload({ draw: false });
    if (dir != null && (dir !== state.cwd || state.filter)) go(dir, 'in');
    else render('fade');
    content.focus({ preventScroll: true });
  }
  function close() {
    if (!state.open) return;
    state.open = false;
    release?.();
    release = null;
    deps.onVisibility?.(false);
    const done = () => { if (!state.open) { root.hidden = true; pane.replaceChildren(); } };
    if (calm()) { done(); return; }
    root.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-14px) scale(0.99)' }],
      { duration: 200, easing: 'ease-in' }).finished.then(done, done);
  }

  const ctx = {
    root, content, state, api, deps, items, find, reload, render, select, paintSelection, renderPreview,
    openItem, go, up, history, setView, setSort, setPreview, filterInput,
    mediaShown: () => !hideMedia(),
    toggleMedia: () => { store.set('media', hideMedia() ? '1' : '0'); indexNodes(); render('fade'); },
  };
  const actions = attachActions(ctx);

  api.vault.onChanged(() => { if (state.open) reload(); });

  return {
    toggle: () => (state.open ? close() : open()),
    open,
    close,
    /** Show `dir`, if the explorer is open — the tree's folders steer it. */
    follow: (dir) => { if (state.open) go(dir, 'in'); },
    get isOpen() { return state.open; },
  };
}
