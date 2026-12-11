/*
 * The prompt's attach list: the vault's notes and folders, searched as you type, opened by the
 * paperclip in the prompt box or by typing @ (assistantAttach.js wires both). ↑ ↓ move, Return
 * picks, Escape closes. Recent notes first while nothing is typed.
 */

import { el } from './goalsKit.js';
import { icon } from './explorerItems.js';
import { rank } from './fuzzy.js';

const NOTE = /\.(md|markdown|pdf)$/i;
const SHOWN = 50;

/** Notes and folders from the vault's tree: [{path, folder, mtimeMs}]. */
export function attachable(nodes, out = []) {
  for (const node of nodes || []) {
    if (node.kind === 'dir') { out.push({ path: node.path, folder: true, mtimeMs: 0 }); attachable(node.children, out); }
    else if (NOTE.test(node.path)) out.push({ path: node.path, folder: false, mtimeMs: node.mtimeMs || 0 });
  }
  return out;
}

/** What the list shows for a query: the best matches, or with no query recent notes then folders. */
export function choices(items, query) {
  const q = query.trim();
  if (!q) {
    const notes = items.filter((i) => !i.folder).sort((a, b) => b.mtimeMs - a.mtimeMs);
    return [...notes, ...items.filter((i) => i.folder)].slice(0, SHOWN);
  }
  return rank(q, items, (i) => i.path, { paths: true }).slice(0, SHOWN).map((r) => r.item);
}

export function attachPicker({ host, load, onPick }) {
  const box = el('div', 'ap');
  box.hidden = true;
  const search = el('input', 'ap-search');
  search.placeholder = 'Attach a note or folder…';
  search.setAttribute('aria-label', 'Find a note or folder to attach');
  const list = el('div', 'ap-list');
  list.setAttribute('role', 'listbox');
  box.append(search, list);
  host.prepend(box);
  let items = [];
  let shown = [];
  let at = 0;
  let back = null;

  const draw = () => {
    shown = choices(items, search.value);
    at = Math.min(at, Math.max(0, shown.length - 1));
    if (!shown.length) { list.replaceChildren(el('div', 'ap-empty', items.length ? 'Nothing matches' : 'No notes in this vault')); return; }
    list.replaceChildren(...shown.map((item, i) => {
      const row = el('div', `ap-row${i === at ? ' is-on' : ''}`);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === at));
      const cut = item.path.lastIndexOf('/');
      row.append(icon(item.folder ? 'folder' : 'note', 'g-icon'),
        el('span', 'ap-name', item.path.slice(cut + 1).replace(NOTE, '')),
        el('span', 'ap-where', cut > 0 ? item.path.slice(0, cut) : ''));
      row.addEventListener('mousedown', (e) => { e.preventDefault(); pick(item); });
      row.addEventListener('mousemove', () => { if (at !== i) { at = i; mark(); } });
      return row;
    }));
  };
  const mark = () => [...list.children].forEach((r, i) => { r.classList.toggle('is-on', i === at); r.setAttribute('aria-selected', String(i === at)); });

  function pick(item) { close(); onPick(item); }

  async function open(returnTo) {
    back = returnTo || null;
    search.value = '';
    at = 0;
    box.hidden = false;
    search.focus();
    list.replaceChildren(el('div', 'ap-empty', 'Loading…'));
    try { items = attachable(await load()); } catch { items = []; }
    if (!box.hidden) draw();
  }

  /** Closed by a pick or Escape, the prompt has the focus back; by clicking away, it stays there. */
  function close(refocus = true) {
    if (box.hidden) return;
    box.hidden = true;
    if (refocus) back?.focus();
  }

  search.addEventListener('input', () => { at = 0; draw(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      mark();
      list.children[at]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown[at]) pick(shown[at]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  search.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== search) close(false); }, 0));

  return { open, close, get isOpen() { return !box.hidden; } };
}
