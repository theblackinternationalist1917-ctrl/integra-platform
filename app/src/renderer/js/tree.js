/*
 * The file tree.
 *
 * Rendered as a flat list of rows with an indent depth rather than nested containers: a
 * vault of a few thousand notes is common, and nesting DOM per folder makes collapse and
 * scroll cost proportional to depth for no benefit.
 *
 * Everything here is built with `textContent` and `dataset`. Nothing in this file ever
 * concatenates a file name into markup — names come from the filesystem, so they are
 * untrusted, and `innerHTML` with a name in it is the classic way a note called
 * `<img onerror=…>.md` becomes a problem.
 *
 * Bookmarks come first in optional named folders. Each destination opens in its own view;
 * only explicitly bookmarked atlases appear here. Bookmark groups retain the existing pinboard
 * format so old notes, aliases and folder ordering survive migration.
 */

import { circuitTree } from './circuitTree.js';
import { treeMotion } from './treeMotion.js';

const CHEVRON = '▸';

const title = (n) => n.name.replace(/\.md$/i, '').toLowerCase();
/** Sort orders, as Obsidian offers them: `[key, direction]`. Folders stay first in each. */
export const SORTS = {
  'name-asc': [title, 1],
  'name-desc': [title, -1],
  'modified-new': [(n) => n.mtimeMs || 0, -1],
  'modified-old': [(n) => n.mtimeMs || 0, 1],
  'created-new': [(n) => n.birthtimeMs || 0, -1],
  'created-old': [(n) => n.birthtimeMs || 0, 1],
};

const ATLAS = /\.atlas$/i;
export class Tree {
  constructor(root, { onOpen, onOpenFile, onFolder }) {
    this.root = root;
    this.motion = treeMotion(root);
    window.addEventListener('integra:look-changed', () => circuitTree([...this.root.children]));
    this.onOpen = onOpen;
    this.onOpenFile = onOpenFile;
    this.onFolder = onFolder;
    this.showContents = new Set(); // atlas folders opened up as folders ("Show contents")
    this.collapsed = new Set();
    this.activePath = null;
    this.nodes = [];
    /** Personal bookmarks in the existing pinboard storage format. */
    this.pinboard = { own: [], ownName: '' };
    /** Order within each folder (folders always first): see SORTS. */
    this.sort = 'name-asc';
    /** Opening a note expands its folders and scrolls it into view. */
    this.autoReveal = false;
    this.root.addEventListener('click', (event) => this.#onClick(event));
    this.root.addEventListener('keydown', event => {
      if (!['Enter', ' '].includes(event.key) || event.target.closest('input, button')) return;
      if (!event.target.matches('.row[data-pinned]')) return;
      event.preventDefault(); this.#onClick(event);
    });
  }

  setNodes(nodes) {
    this.motion.files(nodes);
    this.nodes = nodes;
    this.render();
  }

  setPinned(pinboard) {
    this.motion.pins(pinboard);
    if (JSON.stringify(pinboard) === JSON.stringify(this.pinboard)) return;
    this.pinboard = structuredClone(pinboard);
    this.render();
  }

  setActive(path) {
    this.activePath = path;
    if (this.autoReveal && path) { this.reveal(path); return; }
    this.#paintActive(path);
  }

  #paintActive(path) {
    for (const row of this.root.children) {
      const active = String(row.dataset.path === path);
      if (row.dataset.active !== active) row.dataset.active = active;
    }
    circuitTree([...this.root.children]);
  }

  resetMotion() { this.motion.reset(); }

  /** Expand every folder above `path` and bring its row into view. */
  reveal(path) {
    const parts = path.split('/');
    let opened = false;
    for (let i = 1; i < parts.length; i += 1) opened = this.collapsed.delete(parts.slice(0, i).join('/')) || opened;
    if (opened) this.render();
    else this.#paintActive(path);
    this.root.querySelector(`.row[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Every folder closed, or every folder open. */
  collapseAll() {
    const all = [];
    const walk = (nodes) => nodes.forEach((n) => { if (n.kind === 'dir') { all.push(n.path); walk(n.children || []); } });
    walk(this.nodes);
    this.collapsed = new Set(all);
    this.render();
  }
  expandAll() {
    this.collapsed.clear();
    this.render();
  }
  /** True when no folder is open — what the collapse button offers to undo. */
  get allCollapsed() {
    return this.nodes.filter((n) => n.kind === 'dir').every((n) => this.collapsed.has(n.path));
  }

  setSort(mode) {
    this.sort = SORTS[mode] ? mode : 'name-asc';
    this.render();
  }

  #sorted(nodes) {
    const [key, dir] = SORTS[this.sort];
    return [...nodes].sort((a, b) => {
      if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
      const x = key(a); const y = key(b);
      return (x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)) * dir;
    });
  }

  render() {
    const rows = [];
    // Atlas-only folders (such as Maps) belong to Atlas too. A mixed folder still shows
    // its ordinary files, and genuinely empty folders stay available for new notes.
    const visible = nodes => nodes.flatMap(node => {
      if (node.kind !== 'dir') return [node];
      if (ATLAS.test(node.name) && !this.showContents.has(node.path)) return [];
      const children = visible(node.children || []);
      return node.children?.length && !children.length ? [] : [{ ...node, children }];
    });
    const walk = (nodes, depth) => {
      for (const node of this.#sorted(nodes)) {
        rows.push(this.#row(node, depth));
        if (node.kind === 'dir' && !this.collapsed.has(node.path) && !(ATLAS.test(node.name) && !this.showContents.has(node.path))) {
          walk(node.children || [], depth + 1);
        }
      }
    };
    walk(visible(this.nodes), 0);
    const elements = [...this.#pinnedRows(), ...rows];
    circuitTree(elements);
    this.root.replaceChildren(...elements);
    this.motion.paint(elements);
  }

  /** Only explicitly saved bookmarks live above the vault files. */
  #pinnedRows() {
    const { own } = this.pinboard;
    const head = document.createElement('div');
    head.className = 'pin-head';
    const label = document.createElement('span'); label.className = 'name'; label.textContent = 'Bookmarks'; label.setAttribute('role', 'heading'); label.setAttribute('aria-level', '2');
    const add = document.createElement('button'); add.type = 'button'; add.className = 'bookmark-add-folder'; add.textContent = '+';
    add.title = 'New bookmark folder'; add.setAttribute('aria-label', add.title);
    add.addEventListener('click', event => { event.stopPropagation(); this.pins?.arrange.newGroup({}); });
    head.append(label, add);
    const out = [head];
    const files = new Map();
    const walk = nodes => nodes.forEach(n => { files.set(n.path, n); if (n.kind === 'dir') walk(n.children || []); });
    walk(this.nodes);
    const place = (list, depth) => {
      for (const n of list) {
        if (n.group) { out.push(this.#groupRow(n, depth)); if (n.open) place(n.items, depth + 1); }
        else {
          const node = files.get(n.path);
          const row = node ? this.#pinnedRow(node, depth, { title: n.title }) : this.#row({ path: n.path, name: n.title || n.path.replace(/\/$/, '').split('/').pop(), kind: 'bookmark' }, depth);
          row.dataset.kind = 'bookmark'; row.dataset.pinned = 'true'; row.tabIndex = 0;
          delete row.dataset.editable;
          out.push(row);
        }
      }
    };
    place(own || [], 0);
    const end = document.createElement('div'); end.className = 'pin-end'; out.push(end);
    return out;
  }

  #pinnedRow(node, depth, { title = '' } = {}) {
    const row = this.#row(node, depth);
    row.dataset.pinned = 'true';
    // A pin's own name, shown only here: the note keeps its name (the tooltip says which note).
    if (title) { row.querySelector('.name').textContent = title; row.dataset.titled = 'true'; }
    return row;
  }

  /** A group of one's own pins: a row like a folder's, opened and closed the same way. */
  #groupRow(group, depth) {
    const row = document.createElement('div');
    row.className = 'row';
    row.style.setProperty('--depth', String(depth));
    row.dataset.depth = String(depth);
    row.dataset.kind = 'pin-group';
    row.dataset.pinned = 'true';
    row.dataset.group = group.group;
    row.dataset.collapsed = String(!group.open);
    const chev = document.createElement('span');
    chev.className = 'chev';
    chev.textContent = CHEVRON;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = group.name || 'Folder';
    row.append(chev, name);
    row.title = group.name || 'Unnamed bookmark folder';
    row.tabIndex = 0;
    row.draggable = true;
    return row;
  }

  #row(node, depth) {
    const row = document.createElement('div');
    row.className = 'row';
    row.style.setProperty('--depth', String(depth));
    row.dataset.path = node.path;
    row.dataset.depth = String(depth);
    row.dataset.kind = node.kind;
    row.dataset.active = String(node.path === this.activePath);
    if (node.kind === 'dir') {
      row.dataset.collapsed = String(this.collapsed.has(node.path));
      // An atlas (plan 02) is a folder shown as one item; "Show contents" opens it up for hand-editing.
      if (ATLAS.test(node.name)) { row.dataset.atlas = 'true'; row.dataset.collapsed = String(!this.showContents.has(node.path)); }
    } else {
      row.dataset.editable = String(Boolean(node.editable));
    }

    const chev = document.createElement('span');
    chev.className = 'chev';
    chev.textContent = CHEVRON;

    const name = document.createElement('span');
    name.className = 'name';
    // textContent, never innerHTML: the name came off disk.
    name.textContent = node.kind === 'file' ? node.name.replace(/\.md$/i, '') : node.name.replace(ATLAS, '');

    row.append(chev, name);
    row.title = node.path;
    // Drag a file into a note to link to it: `[[Note]]`, or `![[image.png]]` for a picture,
    // which the editor's own drop puts where the pointer lets go.
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      // ⌥-drag a file out to Finder: a plain copy of it (only a sealed vault has anything to decrypt).
      if (event.altKey && node.kind === 'file') { event.preventDefault(); window.integra.vault.dragOut(node.path).catch(() => {}); return; }
      if (node.kind === 'file') {
        const isNote = /\.md$/i.test(node.name);
        const link = isNote ? `[[${node.name.replace(/\.md$/i, '')}]]` : `![[${node.name}]]`;
        event.dataTransfer.setData('text/plain', link);
      }
      // Files and folders can move within the sidebar; notes still drag into the editor as links.
      if (node.kind !== 'bookmark') event.dataTransfer.setData('application/x-integra-paths', JSON.stringify([node.path]));
      else event.dataTransfer.setData('text/plain', node.path);
      event.dataTransfer.effectAllowed = 'all';
    });
    return row;
  }

  #onClick(event) {
    const row = event.target.closest('.row');
    if (!row) return;
    const path = row.dataset.path;
    if (row.dataset.kind === 'pin-group') { this.onPinGroup?.(row.dataset.group, row.dataset.collapsed === 'true'); return; }
    if (row.dataset.kind === 'bookmark') { this.onBookmark?.(path); return; }
    if (row.dataset.atlas === 'true' && !this.showContents.has(path) && this.onOpenAtlas) { this.onOpenAtlas(path); return; }
    if (row.dataset.kind === 'dir') {
      if (this.collapsed.has(path)) this.collapsed.delete(path);
      else this.collapsed.add(path);
      this.render();
      this.onFolder?.(path);
      return;
    }
    // ⌘-click (Ctrl elsewhere) opens it in a new pane to the right; with ⌥ too, to the left (panes.js).
    if ((event.metaKey || event.ctrlKey) && this.openBeside) { this.openBeside(path, event.altKey ? 'left' : 'right'); return; }
    if (row.dataset.editable === 'false') { this.onOpenFile?.(path); return; }
    this.onOpen?.(path);
  }
}
