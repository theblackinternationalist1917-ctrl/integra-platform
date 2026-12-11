/*
 * What you can do in the file explorer: select, open, rename, duplicate, move, import, trash,
 * undo, and the menus and keys for all of it. `ctx` is the explorer (explorer.js).
 *
 *   click / ⌘-click / ⇧-click   select one / add or remove / select a run
 *   double-click, Enter         open (a folder is entered, a note opens in the editor)
 *   ⌘↑  ⌘[  ⌘]                  enclosing folder, back, forward
 *   arrows                      move; with ⇧, extend the selection
 *   F2                          rename (a note's links follow it)
 *   ⌘D  ⌘⌫  ⌘Z  ⌘A              duplicate, move to Trash, undo, select all
 *   ⇧⌘N                         new folder
 *   Space                       show or hide the preview
 *   typing a name               jumps to it
 *
 * Nothing here deletes: "Move to Trash" is the OS Trash, and ⌘Z puts back what a rename, a
 * move or a new file did.
 */

import { el, typeOf, displayName } from './explorerItems.js';
import { menu, dismissMenu } from './contextMenu.js';
import { renameWithLinks } from './inlineTitle.js';
import { REVEAL, REVEAL_FOLDER } from './platform.js';
import { plainError } from './dom.js';

export { menu, dismissMenu };

const mac = /Mac/.test(navigator.platform);
const MOD = mac ? '⌘' : 'Ctrl+';
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const MIME = 'application/x-integra-paths';

export function attachActions(ctx) {
  const { content, state, api, deps } = ctx;
  const undo = [];
  const selected = () => [...state.selected];

  async function changed(pairs) {
    await ctx.reload();
    deps.afterChange?.();
    if (pairs?.length) deps.afterMove?.(pairs);
  }
  const fail = (e) => deps.setStatus(plainError(e));

  // --- selection ---------------------------------------------------------------------------
  content.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const item = e.target.closest('.ex-item[data-path]');
    if (!item) { if (e.target === content || e.target.closest('.ex-grid, .ex-list')) ctx.select([]); return; }
    const path = item.dataset.path;
    const list = ctx.items().map((n) => n.path);
    if (e.shiftKey && state.anchor) {
      const [a, b] = [list.indexOf(state.anchor), list.indexOf(path)].sort((x, y) => x - y);
      state.selected = new Set(list.slice(a, b + 1));
      state.focus = path;
      ctx.paintSelection();
      ctx.renderPreview();
    } else if (e.metaKey || e.ctrlKey) {
      if (state.selected.has(path)) state.selected.delete(path); else state.selected.add(path);
      state.focus = path;
      state.anchor = path;
      ctx.paintSelection();
      ctx.renderPreview();
    } else if (!state.selected.has(path) || state.selected.size > 1) {
      ctx.select([path]);
    }
  });
  content.addEventListener('dblclick', (e) => {
    const item = e.target.closest('.ex-item[data-path]');
    if (item && !e.target.closest('input')) ctx.openItem(item.dataset.path);
  });

  // --- rename --------------------------------------------------------------------------------
  function rename(path) {
    const item = content.querySelector(`.ex-item[data-path="${CSS.escape(path)}"]`);
    const node = ctx.find(path);
    if (!item || !node) return;
    const label = item.querySelector('.ex-name');
    const input = el('input', 'ex-rename');
    input.value = displayName(node);
    input.spellcheck = false;
    label.replaceWith(input);
    input.focus();
    input.select();
    item.draggable = false;
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      const name = input.value.trim().replace(/[\\/:]/g, '-').replace(/^\.+/, '');
      // The field goes first, so the redraw that follows a rename is not held off by it.
      if (commit && name) label.textContent = name;
      input.replaceWith(label);
      const ext = typeOf(node) === 'note' ? node.name.match(/\.(md|markdown|txt)$/i)?.[0] ?? '' : '';
      const to = join(dirOf(path), `${name}${ext}`);
      if (!commit || !name || to === path) { ctx.render(null); content.focus(); return; }
      try {
        await deps.flush?.();
        const updated = await renameWithLinks(api, path, to);
        undo.push({ kind: 'move', pairs: [{ from: path, to }] });
        await changed([{ from: path, to }]);
        ctx.select([to]);
        if (updated) deps.setStatus(`Renamed, and updated links in ${updated} note${updated === 1 ? '' : 's'}`);
      } catch (e) { fail(e); ctx.render(null); }
      content.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  // --- create, duplicate, trash, move, import ---------------------------------------------
  const taken = (dir, name) => (ctx.find(join(dir, name)) != null);
  async function newNote() {
    let name = 'Untitled.md';
    for (let n = 2; taken(state.cwd, name); n += 1) name = `Untitled ${n}.md`;
    try {
      await api.vault.create(join(state.cwd, name), '');
      undo.push({ kind: 'create', path: join(state.cwd, name) });
      await changed();
      ctx.select([join(state.cwd, name)]);
      rename(join(state.cwd, name));
    } catch (e) { fail(e); }
  }
  async function newFolder() {
    try {
      const path = await api.vault.mkdir(state.cwd, 'New folder');
      undo.push({ kind: 'create', path });
      await changed();
      ctx.select([path]);
      rename(path);
    } catch (e) { fail(e); }
  }
  async function duplicate(paths = selected()) {
    const made = [];
    try {
      for (const p of paths) made.push(await api.vault.duplicate(p));
      for (const path of made) undo.push({ kind: 'create', path });
      await changed();
      ctx.select(made);
    } catch (e) { fail(e); }
  }
  async function trash(paths = selected()) {
    if (!paths.length) return;
    await deps.flush?.();
    try {
      for (const p of paths) await api.vault.trash(p);
      deps.setStatus(`Moved ${paths.length === 1 ? `“${displayName(ctx.find(paths[0]) || { name: paths[0], kind: 'file' })}”` : `${paths.length} items`} to the Trash`);
      await changed(paths.map((from) => ({ from, to: null })));
    } catch (e) { fail(e); }
  }
  async function move(paths, dir) {
    const moving = paths.filter((p) => dirOf(p) !== dir && !(dir === p || dir.startsWith(`${p}/`)));
    if (!moving.length) return;
    try {
      await deps.flush?.();
      const pairs = await api.vault.move(moving, dir);
      if (pairs.length) undo.push({ kind: 'move', pairs });
      await changed(pairs);
      deps.setStatus(`Moved ${pairs.length} item${pairs.length === 1 ? '' : 's'} to ${dir.split('/').pop() || deps.vaultName()}`);
    } catch (e) { fail(e); }
  }
  async function undoLast() {
    const step = undo.pop();
    if (!step) { deps.setStatus('Nothing to undo'); return; }
    try {
      if (step.kind === 'move') {
        for (const { from, to } of [...step.pairs].reverse()) await renameWithLinks(api, to, from);
        await changed(step.pairs.map(({ from, to }) => ({ from: to, to: from })));
        ctx.select(step.pairs.map((p) => p.from).filter((p) => dirOf(p) === state.cwd));
      } else if (step.kind === 'create') {
        await api.vault.trash(step.path);
        await changed([{ from: step.path, to: null }]);
      }
      deps.setStatus('Undone');
    } catch (e) { fail(e); }
  }
  const linkFor = (node) => (typeOf(node) === 'note' ? `[[${displayName(node)}]]` : `![[${node.name}]]`);
  function copyLinks(paths = selected()) {
    const links = paths.map(ctx.find).filter(Boolean).filter((n) => n.kind !== 'dir').map(linkFor);
    if (!links.length) return;
    navigator.clipboard.writeText(links.join('\n')).then(() => deps.setStatus(links.length === 1 ? `Copied ${links[0]}` : `Copied ${links.length} links`));
  }

  // --- menus ---------------------------------------------------------------------------------
  function itemMenu(x, y) {
    const paths = selected();
    const one = paths.length === 1 ? ctx.find(paths[0]) : null;
    const files = paths.map(ctx.find).filter((n) => n && n.kind !== 'dir');
    menu(x, y, [
      { label: one?.kind === 'dir' ? 'Open folder' : 'Open', key: '↩', run: () => ctx.openItem(paths[0]), disabled: !one },
      { label: 'Open in default app', run: () => api.vault.openExternal(paths[0]).catch(fail), disabled: !one || one.kind === 'dir' },
      { label: REVEAL, run: () => api.vault.reveal(paths[0]), disabled: !one },
      ...(one && /\.md$/i.test(one.path) ? [{ label: 'Export to PDF…', run: () => deps.exportPdf(one.path) }] : []),
      ...(one && one.kind !== 'dir' && deps.publishToNetwork ? [{ label: 'Publish to network…', run: () => deps.publishToNetwork(one.path) }] : []),
      '-',
      { label: files.length > 1 ? `Copy ${files.length} links` : 'Copy link', run: () => copyLinks(paths), disabled: !files.length },
      { label: 'Rename…', key: 'F2', run: () => rename(paths[0]), disabled: !one },
      { label: 'Duplicate', key: `${MOD}D`, run: () => duplicate(paths) },
      '-',
      { label: paths.length > 1 ? `Move ${paths.length} items to Trash` : 'Move to Trash', key: `${MOD}⌫`, danger: true, run: () => trash(paths) },
    ]);
  }
  function backgroundMenu(x, y) {
    menu(x, y, [
      { label: 'New note', run: newNote },
      { label: 'New folder', key: mac ? `⇧${MOD}N` : `${MOD}Shift+N`, run: newFolder },
      '-',
      { label: 'View as icons', checked: state.view === 'grid', run: () => ctx.setView('grid') },
      { label: 'View as list', checked: state.view === 'list', run: () => ctx.setView('list') },
      { label: state.preview ? 'Hide preview' : 'Show preview', key: 'Space', run: () => ctx.setPreview(!state.preview) },
      { label: 'Sort by…', run: () => sortMenu(null, x, y) },
      { label: 'Show attachments folder', checked: ctx.mediaShown(), run: ctx.toggleMedia },
      '-',
      { label: REVEAL_FOLDER, run: () => api.vault.reveal(state.cwd || '.') },
      { label: 'Undo', key: `${MOD}Z`, run: undoLast, disabled: !undo.length },
    ]);
  }
  function sortMenu(anchor, x, y) {
    const r = anchor?.getBoundingClientRect();
    const pick = (key) => () => ctx.setSort(key, state.sort === key ? -state.dir : key === 'name' || key === 'kind' ? 1 : -1);
    menu(r ? r.left : x, r ? r.bottom + 4 : y, [
      ...[['name', 'Name'], ['modified', 'Date modified'], ['created', 'Date created'], ['size', 'Size'], ['kind', 'Kind']]
        .map(([key, label]) => ({ label, checked: state.sort === key, key: state.sort === key ? (state.dir > 0 ? '↑' : '↓') : '', run: pick(key) })),
    ]);
  }
  content.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const item = e.target.closest('.ex-item[data-path]');
    if (item) {
      if (!state.selected.has(item.dataset.path)) ctx.select([item.dataset.path]);
      itemMenu(e.clientX, e.clientY);
    } else {
      ctx.select([]);
      backgroundMenu(e.clientX, e.clientY);
    }
  });

  // --- drag and drop ---------------------------------------------------------------------------
  content.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.ex-item[data-path]');
    if (!item) return;
    if (!state.selected.has(item.dataset.path)) ctx.select([item.dataset.path]);
    const paths = selected();
    e.dataTransfer.setData(MIME, JSON.stringify(paths));
    // Dropped in a note instead, they become links, as from the tree.
    e.dataTransfer.setData('text/plain', paths.map(ctx.find).filter((n) => n && n.kind !== 'dir').map(linkFor).join('\n'));
    e.dataTransfer.effectAllowed = 'copyMove';
    for (const p of paths) content.querySelector(`.ex-item[data-path="${CSS.escape(p)}"]`)?.classList.add('is-dragging');
  });
  content.addEventListener('dragend', () => content.querySelectorAll('.is-dragging').forEach((n) => n.classList.remove('is-dragging')));

  /** Where a drop would land: a folder item, a path segment, the up button, or this folder. */
  function dropTarget(e) {
    const folder = e.target.closest('.ex-item[data-type="folder"]');
    if (folder) return { el: folder, dir: folder.dataset.path };
    const crumb = e.target.closest('[data-drop-dir]');
    if (crumb) return { el: crumb, dir: crumb.dataset.drop };
    if (e.target.closest('[data-drop="up"]') && state.cwd) return { el: e.target.closest('[data-drop="up"]'), dir: dirOf(state.cwd) };
    if (e.target.closest('.ex-content')) return { el: content, dir: state.cwd };
    return null;
  }
  let hovered = null;
  const mark = (target) => {
    if (hovered !== target?.el) { hovered?.classList.remove('is-drop'); hovered = target?.el ?? null; hovered?.classList.add('is-drop'); }
  };
  ctx.root.addEventListener('dragover', (e) => {
    const target = dropTarget(e);
    const inside = e.dataTransfer.types.includes(MIME);
    const files = e.dataTransfer.types.includes('Files');
    if (!target || (!inside && !files) || (inside && target.el === content)) { mark(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = inside ? 'move' : 'copy';
    mark(target);
  });
  ctx.root.addEventListener('dragleave', (e) => { if (!ctx.root.contains(e.relatedTarget)) mark(null); });
  ctx.root.addEventListener('drop', async (e) => {
    const target = dropTarget(e);
    mark(null);
    if (!target) return;
    e.preventDefault();
    const inside = e.dataTransfer.getData(MIME);
    if (inside) { await move(JSON.parse(inside), target.dir); return; }
    if (e.dataTransfer.files.length) {
      try {
        const made = await api.vault.importDropped(e.dataTransfer.files, target.dir);
        for (const path of made) undo.push({ kind: 'create', path });
        await changed();
        if (target.dir === state.cwd) ctx.select(made);
        deps.setStatus(`Added ${made.length} file${made.length === 1 ? '' : 's'}`);
      } catch (err) { fail(err); }
    }
  });

  // --- keys --------------------------------------------------------------------------------
  let typed = '';
  let typedAt = 0;
  function step(dx, dy, extend) {
    const nodes = [...content.querySelectorAll('.ex-item[data-path]')];
    if (!nodes.length) return;
    const at = Math.max(0, nodes.findIndex((n) => n.dataset.path === state.focus));
    const top = nodes[0].offsetTop;
    const columns = state.view === 'grid' ? Math.max(1, nodes.filter((n) => n.offsetTop === top).length) : 1;
    const next = state.focus == null ? 0 : Math.min(nodes.length - 1, Math.max(0, at + dx + dy * columns));
    const path = nodes[next].dataset.path;
    if (extend) {
      const list = nodes.map((n) => n.dataset.path);
      const [a, b] = [list.indexOf(state.anchor ?? path), next].sort((x, y) => x - y);
      state.selected = new Set(list.slice(a, b + 1));
      state.focus = path;
      ctx.paintSelection();
      ctx.renderPreview();
      nodes[next].scrollIntoView({ block: 'nearest' });
    } else ctx.select([path]);
  }
  content.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (mod && k === 'ArrowUp') { handled(); ctx.up(); return; }
    if (mod && k === 'ArrowDown') { handled(); if (state.focus) ctx.openItem(state.focus); return; }
    if (mod && (k === '[' || k === ']')) { handled(); ctx.history(k === '[' ? -1 : 1); return; }
    if (mod && k.toLowerCase() === 'a') { handled(); ctx.select(ctx.items().map((n) => n.path), state.focus); return; }
    if (mod && k.toLowerCase() === 'd') { handled(); duplicate(); return; }
    if (mod && k.toLowerCase() === 'z') { handled(); undoLast(); return; }
    if (mod && e.shiftKey && k.toLowerCase() === 'n') { handled(); newFolder(); return; }
    if ((mod && k === 'Backspace') || k === 'Delete') { handled(); trash(); return; }
    if (mod) return;
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (moves[k]) {
      handled();
      const [dx, dy] = state.view === 'list' ? [0, moves[k][0] + moves[k][1]] : moves[k];
      step(dx, dy, e.shiftKey);
      return;
    }
    if (k === 'Enter') { handled(); if (state.focus) ctx.openItem(state.focus); return; }
    if (k === 'F2') { handled(); if (state.focus) rename(state.focus); return; }
    if (k === ' ') { handled(); ctx.setPreview(!state.preview); return; }
    if (k.length === 1 && !e.altKey && k !== ' ' && !e.shiftKey) {
      // Type a name to jump to it, as in Finder.
      typed = Date.now() - typedAt > 700 ? k : typed + k;
      typedAt = Date.now();
      const hit = ctx.items().find((n) => displayName(n).toLowerCase().startsWith(typed.toLowerCase()));
      if (hit) { handled(); ctx.select([hit.path]); }
    }
  });

  return { newNote, newFolder, sortMenu, rename, trash, duplicate, undoLast };
}
