/*
 * Right-click in the file list, laid out as Obsidian lays out its file explorer's menu:
 *
 *   a note or file   Open · Open in default app · Reveal in Finder · Export to PDF · Bookmark
 *                    (one's own pin, in the pinned section: Rename pin… · Move to group… too — pinsEdit.js)
 *                    Copy link · Copy path · Copy full path
 *                    Rename · Make a copy · Move to… · Move to Trash
 *   a folder         New note, document, spreadsheet, presentation · New folder
 *                    Copy path · Copy full path · Reveal in Finder
 *                    Rename · Move to… · Move to Trash
 *   empty space      New note, document, spreadsheet, presentation · New folder · Sort by… · Collapse or expand all
 *   a pin group, or a pinned section's label: pinsEdit.js
 *
 * Two improvements on Obsidian: "Move to…" lists the vault's folders right in the menu rather
 * than opening a separate search box, and renaming happens in place, in the row, with links to
 * the note updated (inlineTitle.js).
 */

import { menu } from './contextMenu.js';
import { renameWithLinks } from './inlineTitle.js';
import { REVEAL } from './platform.js';
import { addToQuickNote, wikilink } from './refsMake.js';
import { openAccessSheet } from './communityAccess.js';
import { plainError as plain } from './dom.js';

const dirOf = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const nameOf = (p) => p.split('/').pop();

export function treeMenu({ tree, api, refresh, setStatus, editor, nameInPlace, newFolder, sortMenu, toggleCollapse, newEntries, exportPdf, publishToNetwork, closeNote, root, locks }) {
  const folders = () => [...tree.root.querySelectorAll('.row[data-kind="dir"]')].map((r) => r.dataset.path);
  const isOpenIn = (path) => editor.path && (editor.path === path || editor.path.startsWith(`${path}/`));
  const toQuickNote = (path, x, y) => addToQuickNote({ api, setStatus }, [wikilink(path)], x, y);
  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => setStatus(`Copied ${what}`));

  /** After a move or rename, an open note follows it; after a trash, it closes. */
  async function follow(from, to) {
    await refresh();
    if (!isOpenIn(from)) return;
    if (to) await tree.onOpen(to + editor.path.slice(from.length));
    else closeNote();
  }

  async function moveTo(path, dir) {
    if (dirOf(path) === dir || dir === path || dir.startsWith(`${path}/`)) return;
    try {
      await editor.flush?.();
      const [pair] = await api.vault.move([path], dir);
      if (pair) { await follow(pair.from, pair.to); setStatus(`Moved to ${dir ? nameOf(dir) : 'the top of the vault'}`); }
    } catch (e) { setStatus(plain(e)); }
  }
  function moveMenu(path, x, y) {
    const here = dirOf(path);
    const choices = ['', ...folders()].filter((d) => d !== here && d !== path && !d.startsWith(`${path}/`));
    menu(x, y, choices.length
      ? choices.map((d) => ({ label: d ? d.split('/').join(' › ') : 'Top of the vault', run: () => moveTo(path, d) }))
      : [{ label: 'No other folders', disabled: true, run: () => {} }]);
  }
  async function trash(path) {
    try {
      await editor.flush?.();
      await api.vault.trash(path);
      setStatus(`Moved “${nameOf(path).replace(/\.md$/i, '')}” to the Trash`);
      await follow(path, null);
    } catch (e) { setStatus(plain(e)); }
  }
  async function duplicate(path) {
    try { const made = await api.vault.duplicate(path); await refresh(); tree.reveal(made); } catch (e) { setStatus(plain(e)); }
  }
  const shared = (path, x, y) => [
    { label: 'Copy path', run: () => copy(path, 'the path') },
    { label: 'Copy full path', run: async () => copy(`${await root()}/${path}`, 'the full path') },
    { label: REVEAL, run: () => api.vault.reveal(path) },
    '-',
    { label: 'Rename…', run: () => nameInPlace(path) },
    { label: 'Move to…', run: () => moveMenu(path, x, y) },
  ];

  function fileMenu(path, x, y, row) {
    const note = /\.md$/i.test(path);
    // One's own pinned note, right-clicked in the pinned section: naming and grouping the pin too.
    const ownPin = row?.dataset.pinned === 'true' && !row.dataset.general && tree.pins?.arrange;
    menu(x, y, [
      { label: 'Open', run: () => (note ? tree.onOpen(path) : tree.onOpenFile(path)) },
      ...(tree.openBeside ? [{ label: 'Open to the right', run: () => tree.openBeside(path, 'right') },
        { label: 'Open to the left', run: () => tree.openBeside(path, 'left') }] : []),
      { label: 'Open in default app', run: () => api.vault.openExternal(path).catch((e) => setStatus(plain(e))) },
      ...(note ? [{ label: 'Export to PDF…', run: () => exportPdf(path) }] : []),
      ...(publishToNetwork ? [{ label: 'Publish to network…', run: () => publishToNetwork(path) }] : []),
      ...(tree.pins ? [{ label: tree.pins.has(path) ? 'Remove bookmark' : 'Add to bookmarks', run: () => tree.pins.set(path, !tree.pins.has(path)) }] : []),
      ...(ownPin ? tree.pins.arrange.pinItems(path, x, y) : []),
      '-',
      { label: 'Copy link', run: () => copy(note ? `[[${nameOf(path).replace(/\.md$/i, '')}]]` : `![[${nameOf(path)}]]`, 'the link') },
      { label: 'Add to quick note…', run: () => toQuickNote(path, x, y) },
      ...shared(path, x, y),
      { label: 'Make a copy', run: () => duplicate(path) },
      '-',
      { label: 'Move to Trash', danger: true, run: () => trash(path) },
    ]);
  }
  function folderMenu(path, x, y) {
    const atlas = /\.atlas$/i.test(path), open = tree.showContents?.has(path);
    if (atlas) {
      menu(x, y, [
        { label: tree.pins?.has(path) ? 'Remove bookmark' : 'Add to bookmarks', run: () => tree.pins?.set(path, !tree.pins.has(path)) },
        { label: 'Open atlas', run: () => tree.onOpenAtlas?.(path) },
        { label: open ? 'Hide contents' : 'Show contents', run: () => { if (open) tree.showContents.delete(path); else { tree.showContents.add(path); tree.collapsed.delete(path); } tree.render(); } },
        '-',
        { label: 'Copy link', run: () => copy(`[[${nameOf(path)}]]`, 'the link') },
        { label: 'Add to quick note…', run: () => toQuickNote(`${path}/`, x, y) },
        ...shared(path, x, y),
        '-',
        { label: 'Move to Trash', danger: true, run: () => trash(path) },
      ]);
      return;
    }
    menu(x, y, [
      { label: tree.pins?.has(path + '/') ? 'Remove bookmark' : 'Add to bookmarks', run: () => tree.pins?.set(path + '/', !tree.pins.has(path + '/')) },
      ...newEntries(path),
      { label: 'New folder', run: () => newFolder(path) },
      '-',
      { label: 'Copy link', run: () => copy(wikilink(`${path}/`), 'the link') },
      { label: 'Add to quick note…', run: () => toQuickNote(`${path}/`, x, y) },
      ...shared(path, x, y),
      ...(locks?.canManage() ? ['-', { label: 'Access…', run: () => openAccessSheet({ api, folder: path, setStatus }).then((c) => c && locks.refresh()) }] : []),
      '-',
      { label: 'Move to Trash', danger: true, run: () => trash(path) },
    ]);
  }
  function groundMenu(x, y) {
    menu(x, y, [
      ...newEntries(''),
      { label: 'New folder', run: () => newFolder('') },
      '-',
      { label: 'Sort by…', run: () => sortMenu(x, y) },
      { label: tree.allCollapsed ? 'Expand all' : 'Collapse all', run: toggleCollapse },
    ]);
  }

  tree.root.closest('.panel-scroll').addEventListener('contextmenu', (e) => {
    if (e.target.closest('input')) return;
    e.preventDefault();
    const head = e.target.closest('.pin-head');
    if (head && tree.pins?.arrange) { tree.pins.arrange.headMenu(head, null, e.clientX, e.clientY); return; }
    const row = e.target.closest('.row');
    if (!row) { groundMenu(e.clientX, e.clientY); return; }
    // The row the menu is for stays marked while the menu is open.
    row.classList.add('is-menu');
    const unmark = setInterval(() => { if (!document.querySelector('.ex-menu')) { row.classList.remove('is-menu'); clearInterval(unmark); } }, 150);
    if (row.dataset.kind === 'bookmark') {
      const path = row.dataset.path;
      menu(e.clientX, e.clientY, [
        { label: 'Open', run: () => tree.onBookmark(path) },
        ...tree.pins.arrange.pinItems(path, e.clientX, e.clientY),
        { label: 'Remove bookmark', run: () => tree.pins.set(path, false) },
      ]);
    }
    else if (row.dataset.kind === 'pin-group') tree.pins?.arrange?.groupMenu(row.dataset.group, e.clientX, e.clientY);
    else if (row.dataset.kind === 'dir') folderMenu(row.dataset.path, e.clientX, e.clientY);
    else fileMenu(row.dataset.path, e.clientX, e.clientY, row);
  });
}
