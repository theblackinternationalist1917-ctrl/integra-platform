/*
 * The Files header's buttons — Integra's take on the row above Obsidian's file list:
 *
 *   new (note, document, spreadsheet, presentation, folder) · sort order · search notes · collapse/expand all · file explorer
 *
 * Two things differ. A new note or folder goes where you are working — the folder last
 * clicked in the tree, or the open note's folder — rather than always at the top of the
 * vault; a new folder is named in place. And the sort order is remembered between launches.
 * Where Obsidian has an auto-reveal switch, this has search (vaultSearch.js).
 */

import { menu } from './contextMenu.js';
import { renameWithLinks } from './inlineTitle.js';
import { vaultSearch } from './vaultSearch.js';
import { treeMenu } from './treeMenu.js';
import { areaLocks } from './communityAccess.js';
import { sidebarDrop } from './sidebarDrop.js';
import { noteTypes } from './noteTypes.js';
import { plainError } from './dom.js';

const store = {
  get: (k, d) => { try { return localStorage.getItem(`integra:tree:${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`integra:tree:${k}`, v); } catch { /* this session only */ } },
};
const dirOf = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const join = (dir, name) => (dir ? `${dir}/${name}` : name);

const SORT_LABELS = [
  ['name-asc', 'File name (A to Z)'], ['name-desc', 'File name (Z to A)'], '-',
  ['modified-new', 'Modified time (new to old)'], ['modified-old', 'Modified time (old to new)'], '-',
  ['created-new', 'Created time (new to old)'], ['created-old', 'Created time (old to new)'],
];

export function treeHeader({ tree, api, refresh, setStatus, getFiles, editor, keymap, exportPdf, publishToNetwork, closeNote }) {
  const $ = (id) => document.getElementById(id);
  const collapse = $('tree-collapse');

  // Where new things go: the folder last clicked, else the open note's folder, else the top.
  let here = '';
  const onFolder = tree.onFolder;
  tree.onFolder = (path) => { here = path; onFolder?.(path); };
  const setActive = tree.setActive.bind(tree);
  tree.setActive = (path) => { if (path) here = dirOf(path); setActive(path); paintCollapse(); };

  // While a folder is being named, the tree is not redrawn: the vault reports the folder
  // being created, and a redraw would take the field out from under the typing.
  const render = tree.render.bind(tree);
  let held = false;
  tree.render = () => {
    if (tree.root.querySelector('.tree-rename')) { held = true; return; }
    render();
  };

  function paintCollapse() {
    const all = tree.allCollapsed;
    collapse.classList.toggle('is-expand', all);
    collapse.title = all ? 'Expand all' : 'Collapse all';
    collapse.setAttribute('aria-label', collapse.title);
  }

  /** A row turned into a field for its name — a folder's, or a file's (its extension kept) —
      renamed on Enter or when left, with links updated; an open note follows. */
  function nameInPlace(path) {
    // The row in its place in the vault, not its copy in the pinned section (which may show a pin's own name).
    const row = tree.root.querySelector(`.row:not([data-pinned])[data-path="${CSS.escape(path)}"]`);
    const label = row?.querySelector('.name');
    if (!label) return;
    const input = document.createElement('input');
    input.className = 'tree-rename';
    input.value = label.textContent;
    input.spellcheck = false;
    label.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      const name = input.value.trim().replace(/[\\/:]/g, '-').replace(/^\.+/, '');
      input.replaceWith(label);
      if (held) { held = false; render(); }
      if (!commit || !name || name === label.textContent) return;
      // A note's row shows its name without `.md`; the file keeps it.
      const ext = row.dataset.kind === 'file' && /\.md$/i.test(path) && !/\.md$/i.test(name) ? '.md' : '';
      const to = join(dirOf(path), name + ext);
      try {
        await renameWithLinks(api, path, to);
        await refresh();
        if (editor.path && (editor.path === path || editor.path.startsWith(`${path}/`))) await tree.onOpen(to + editor.path.slice(path.length));
      } catch (e) { setStatus(plainError(e)); }
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  async function newNote(dir = here) {
    here = dir;
    const stamp = new Date().toISOString().slice(0, 10);
    let name = `Untitled ${stamp}.md`;
    const taken = new Set(getFiles().map((f) => f.path.toLowerCase()));
    for (let n = 2; taken.has(join(here, name).toLowerCase()); n += 1) name = `Untitled ${stamp} ${n}.md`;
    const path = join(here, name);
    try {
      await api.vault.create(path, `# ${name.replace(/\.md$/, '')}\n\n`);
      await refresh();
      await tree.onOpen(path);
      // A note just made is one you want to see in the list, whatever auto-reveal is set to.
      tree.reveal(path);
    } catch (e) { setStatus(`Could not create a note: ${e.message}`); }
  }

  async function newFolder(dir = here) {
    here = dir;
    try {
      const path = await api.vault.mkdir(here, 'New folder');
      await refresh();
      tree.reveal(path);
      nameInPlace(path);
    } catch (e) { setStatus(`Could not create a folder: ${e.message}`); }
  }

  // New: a note, a document, a spreadsheet or a presentation, in the folder you are working in (noteTypes.js).
  const types = noteTypes({ api, tree, refresh, setStatus, getFiles, newNote, getBindings: () => keymap.bindings?.() });
  $('new-note').addEventListener('click', (event) => {
    const r = event.currentTarget.getBoundingClientRect();
    menu(r.left, r.bottom + 4, [...types.entries(here), '-', { label: 'New folder', run: () => newFolder() }]);
  });
  const sortMenu = (x, y) => menu(x, y, SORT_LABELS.map((entry) => (entry === '-' ? '-' : {
    label: entry[1],
    checked: tree.sort === entry[0],
    run: () => { tree.setSort(entry[0]); store.set('sort', entry[0]); },
  })));
  $('tree-sort').addEventListener('click', (event) => {
    const r = event.currentTarget.getBoundingClientRect();
    menu(r.left, r.bottom + 4, SORT_LABELS.map((entry) => (entry === '-' ? '-' : {
      label: entry[1],
      checked: tree.sort === entry[0],
      run: () => { tree.setSort(entry[0]); store.set('sort', entry[0]); },
    })));
  });
  const toggleCollapse = () => {
    if (tree.allCollapsed) tree.expandAll(); else tree.collapseAll();
    paintCollapse();
  };
  collapse.addEventListener('click', toggleCollapse);
  const locks = areaLocks({ tree, api });
  treeMenu({ tree, api, locks, refresh, setStatus, editor, nameInPlace, newFolder, sortMenu, toggleCollapse, newEntries: types.entries,
    publishToNetwork, exportPdf: (p) => exportPdf?.(p), closeNote: () => closeNote?.(), root: () => api.goals.vaultRoot() });

  tree.sort = store.get('sort', 'name-asc');
  // The tree's contents change with the vault; the collapse button follows them.
  new MutationObserver(paintCollapse).observe(tree.root, { childList: true });

  const search = vaultSearch({ panel: $('panel-left'), button: $('tree-search'), api, tree, editor, keymap });
  sidebarDrop({ panel: $('panel-left'), tree, api, refresh, setStatus, beforeMove: async () => {
    await editor.flush();
    if (editor.isOpen && editor.writable && !editor.session && editor.revision !== editor.savedRevision) {
      throw new Error('Save or resolve the current note before moving files.');
    }
  } });
  return { newNote, newFolder, create: (kind) => types.create(kind, here), search: () => search.show() };
}
