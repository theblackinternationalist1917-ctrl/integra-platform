/*
 * The file explorer's pieces of DOM: icons, grid cards, list rows, and the details a note or
 * a file shows about itself. No state lives here; `explorer.js` owns it.
 */

import { kindOf, mediaUrl } from './mediaTypes.js';
import { el } from './dom.js';

export { el };

const SVG = 'http://www.w3.org/2000/svg';

/** Icons as path data on a 24 grid at 1.6 stroke, like every other icon in the app. */
export const ICONS = {
  folder: ['M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z'],
  note: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4', 'M9 12h6', 'M9 15.5h6'],
  image: ['M4 5h16v14H4z', 'M4 16l4.5-4.5 3.5 3.5 2.5-2.5L20 17', 'M15.5 9h.01'],
  pdf: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4', 'M8.5 15.5h7', 'M8.5 12h4'],
  audio: ['M9 17.5V6l10-2v11.5', 'M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z', 'M19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'],
  video: ['M3.5 6.5h12v11h-12z', 'M15.5 10.5l5-3v9l-5-3'],
  file: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4'],
  back: ['M14.5 6l-6 6 6 6'],
  forward: ['M9.5 6l6 6-6 6'],
  up: ['M12 19V5', 'M6 11l6-6 6 6'],
  grid: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  sort: ['M7 4v16', 'M3.5 16.5L7 20l3.5-3.5', 'M13 7h7', 'M13 12h5', 'M13 17h3'],
  preview: ['M3.5 4.5h17v15h-17z', 'M14 4.5v15'],
  newNote: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4', 'M12 11v6', 'M9 14h6'],
  newFolder: ['M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v8.8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z', 'M12 10.5v5.5', 'M9.25 13.25h5.5'],
  reload: ['M20 7v5h-5', 'M19.5 12a7.5 7.5 0 1 1-2-5.2L20 9'],
  home: ['M3.5 10.5L12 3l8.5 7.5', 'M6 9v12h12V9', 'M10 21v-7h4v7'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  search: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5L20 20'],
  explorer: ['M3.5 4.5h7v7h-7z', 'M13.5 4.5h7v7h-7z', 'M3.5 14.5h7v5h-7z', 'M13.5 14.5h7v5h-7z'],
  plus: ['M12 5v14', 'M5 12h14'],
  more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  pin: ['M8.5 3.5h7', 'M9.5 3.5v6l-3 4h11l-3-4v-6', 'M12 13.5v7'],
  star: ['M12 2.9l2.75 5.57 6.15.9-4.45 4.33 1.05 6.12L12 16.93l-5.5 2.89 1.05-6.12L3.1 9.37l6.15-.9z'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 10.5v6m4-6v6'],
  pencil: ['M15.5 5.5l3 3L9 18H6v-3z', 'M13.5 7.5l3 3'],
  chat: ['M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 3.5V16h-1A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5z'],
};

export function icon(name, className = 'ex-icon') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? ICONS.file) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

/** `note`, `folder`, `image`, `pdf`, `audio`, `video`, or `file`. */
export function typeOf(node) {
  if (node.kind === 'dir') return 'folder';
  if (/\.(md|markdown|txt)$/i.test(node.name)) return 'note';
  return kindOf(node.path) || 'file';
}

/** What a person calls it: a note by its title, anything else by its file name. */
export const displayName = (node) => (typeOf(node) === 'note' ? node.name.replace(/\.(md|markdown)$/i, '') : node.name);

const KIND_LABEL = { folder: 'Folder', note: 'Note', image: 'Image', pdf: 'PDF', audio: 'Audio', video: 'Video' };
export const kindLabel = (node) => KIND_LABEL[typeOf(node)] || `${(node.ext || '').replace('.', '').toUpperCase() || 'File'} file`;

// Reuse locale formatters instead of constructing one for every card in a large folder.
const shortTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const datedYear = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** "Today 14:02", "Yesterday", "12 Sep", "12 Sep 2024" — the date as far as it matters. */
export function when(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `Today ${shortTime.format(d)}`;
  if (diff === 1) return `Yesterday ${shortTime.format(d)}`;
  return (d.getFullYear() === now.getFullYear() ? shortDate : datedYear).format(d);
}

export function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** A folder's size is what it holds: its file count, not bytes. */
export function countOf(node) {
  const kids = node.children || [];
  const n = kids.length;
  return n === 0 ? 'Empty' : `${n} item${n === 1 ? '' : 's'}`;
}

/**
 * Markdown reduced to plain prose, for a card: the syntax a reader never sees is dropped —
 * code and diagrams, callout and footnote markers, comments, maths, task boxes, block ids.
 * Cut long; the card clamps it to a few lines with an ellipsis.
 */
export function plainExcerpt(text, max = 600) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/%%[\s\S]*?%%/g, '').replace(/\$\$[\s\S]*?\$\$/g, '');
  const kept = [];
  let fence = false;
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence || !line.trim() || /^#{1,6}\s/.test(line) || /^\s*(---|\*\*\*|\|)/.test(line) || /^\[\^[^\]]+\]:/.test(line)) continue;
    kept.push(line);
  }
  return kept.join(' ')
    .replace(/\[![\w-]+\][+-]?/g, '')
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(/(^|\s)\^[\w-]+(?=\s|$)/g, ' ')
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, (_, t) => t.split('#').filter(Boolean).join(' › '))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)[-*+]\s+\[[ xX]\]\s+/g, '$1')
    .replace(/(^|\s)([-*+]|\d+[.)])\s+/g, '$1')
    .replace(/\$[^$\n]+\$/g, '')
    .replace(/[*_~=`>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The picture at the top of a card: a thumbnail for images, an icon for the rest. */
function visual(node) {
  const type = typeOf(node);
  const box = el('div', `ex-visual ex-visual-${type}`);
  if (type === 'image') {
    const img = el('img', 'ex-thumb');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.src = mediaUrl(node.path);
    img.alt = '';
    box.append(img);
  } else {
    box.append(icon(type, 'ex-icon ex-icon-large'));
    if (type === 'pdf' || type === 'file') box.append(el('span', 'ex-badge', (node.ext || '').replace('.', '').toUpperCase()));
  }
  return box;
}

/** A card for the grid. `excerpt` fills in later, when the note has been read. */
export function card(node) {
  const type = typeOf(node);
  const item = el('div', `ex-item ex-card ex-${type}`);
  item.dataset.path = node.path;
  item.dataset.type = type;
  item.setAttribute('role', 'option');
  item.draggable = true;
  if (type !== 'note') item.append(visual(node));
  const text = el('div', 'ex-card-text');
  text.append(el('div', 'ex-name', displayName(node)));
  if (type === 'note') text.append(el('div', 'ex-excerpt'));
  text.append(el('div', 'ex-meta', type === 'folder' ? countOf(node) : when(node.mtimeMs)));
  item.append(text);
  return item;
}

/** A row for the list view: name, modified, size, kind. */
export function row(node) {
  const type = typeOf(node);
  const item = el('div', `ex-item ex-row ex-${type}`);
  item.dataset.path = node.path;
  item.dataset.type = type;
  item.setAttribute('role', 'option');
  item.draggable = true;
  const name = el('div', 'ex-col ex-col-name');
  name.append(icon(type), el('span', 'ex-name', displayName(node)));
  item.append(
    name,
    el('div', 'ex-col ex-col-date', when(node.mtimeMs)),
    el('div', 'ex-col ex-col-size', type === 'folder' ? countOf(node) : bytes(node.size)),
    el('div', 'ex-col ex-col-kind', kindLabel(node)),
  );
  return item;
}
