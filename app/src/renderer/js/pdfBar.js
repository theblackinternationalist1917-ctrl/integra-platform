/*
 * The PDF reader's bar and its find bar.
 *
 *   [sidebar] name        [tools]        page ⌈8⌋ / 34   − Fit width +   ↻   find   ⋯
 *
 * The tools are pdfEditing.js's, put in the slot in the middle. A compact reader (a PDF in a
 * note) has only its name — which opens the full reader at the same page — the page box and
 * zoom.
 */

import { el, nameOf } from './pdfLib.js';
import { menu } from './contextMenu.js';
import { k, REVEAL } from './platform.js';
import { formatCombo } from './keys.js';
import { plainError } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  sidebar: ['M4 5h16v14H4z', 'M9.5 5v14'],
  rotate: ['M19 12a7 7 0 1 1-2.05-4.95', 'M19 4v4h-4'],
  rotateLeft: ['M5 12a7 7 0 1 0 2.05-4.95', 'M5 4v4h4'],
  search: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5L20 20'],
  more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  minus: ['M6 12h12'],
  plus: ['M6 12h12', 'M12 6v12'],
  up: ['M7 14l5-5 5 5'],
  down: ['M7 10l5 5 5-5'],
  close: ['M7 7l10 10', 'M17 7L7 17'],
  expand: ['M14 5h5v5', 'M19 5l-6 6', 'M10 19H5v-5', 'M5 19l6-6'],
  select: ['M6 4l12 7-5.5 1.5L10 18z'],
  highlight: ['M4 19h16', 'M6.5 15.5l7-7 3.5 3.5-7 7h-3.5z', 'M12.5 6.5l3.5 3.5'],
  text: ['M5 6V4.5h14V6', 'M12 4.5V19', 'M9 19h6'],
  draw: ['M4 17c3-4 5-9 7-9s0 9 2 9 3-5 4.5-5S19 15 20 15'],
  image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 2-2 5 5', 'M15.5 9.5h.01'],
  undo: ['M9 7L5 11l4 4', 'M5 11h9a5 5 0 0 1 0 10h-2'],
  redo: ['M15 7l4 4-4 4', 'M19 11h-9a5 5 0 0 0 0 10h2'],
};

export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tb-icon');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] || []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function iconButton(name, label, run, cls = '') {
  const b = el('button', `tb-button pdf-tb ${cls}`.trim());
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(name));
  b.addEventListener('click', run);
  return b;
}

const ZOOMS = [['page-width', 'Fit width'], ['page-fit', 'Fit page'], ['0.5', '50%'], ['0.75', '75%'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%'], ['2', '200%'], ['3', '300%']];
const DARK = 'integra:pdf:darkPages';
const SIDEBAR = 'integra:pdf:sidebar';
const stored = (key) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const store = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* convenience */ } };

export function pdfBar(ctx) {
  const { bar, root, compact, api, setStatus } = ctx;
  const shortcut = value => formatCombo(value, api.platform);
  const viewer = () => ctx.viewer;

  // --- left: sidebar toggle and name ---------------------------------------------------------
  const left = el('div', 'pdf-bar-left');
  const name = el(compact ? 'button' : 'div', 'pdf-name');
  if (compact) {
    name.type = 'button';
    name.title = 'Open in the reader';
    name.addEventListener('click', () => ctx.onOpenFull?.(ctx.path, viewer()?.currentPageNumber || 1));
  }
  let sideToggle = null;
  if (!compact) {
    sideToggle = iconButton('sidebar', 'Pages and contents', () => ctx.sidebar.toggle());
    left.append(sideToggle);
  }
  left.append(name);

  // --- middle: the editing tools' slot ---------------------------------------------------------
  const tools = el('div', 'pdf-tools');

  // --- right: page, zoom, rotate, find, more -------------------------------------------------------
  const right = el('div', 'pdf-bar-right');
  const pageBox = el('input', 'pdf-page');
  pageBox.type = 'text';
  pageBox.inputMode = 'numeric';
  pageBox.setAttribute('aria-label', 'Page');
  const pageCount = el('span', 'pdf-count');
  const pageWrap = el('label', 'pdf-pagebox');
  pageWrap.append(pageBox, pageCount);
  const go = () => {
    const n = Number.parseInt(pageBox.value, 10);
    if (ctx.doc && n >= 1 && n <= viewer().pagesCount) viewer().currentPageNumber = n;
    pageBox.value = String(viewer()?.currentPageNumber || '');
  };
  pageBox.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { go(); ctx.scroll.focus({ preventScroll: true }); }
    if (event.key === 'Escape') { pageBox.value = String(viewer()?.currentPageNumber || ''); ctx.scroll.focus({ preventScroll: true }); }
  });
  pageBox.addEventListener('focus', () => pageBox.select());
  pageBox.addEventListener('blur', go);

  const zoomSelect = el('select', 'pdf-zoom');
  zoomSelect.setAttribute('aria-label', 'Zoom');
  const custom = new Option('', 'custom');
  custom.hidden = true;
  zoomSelect.append(...ZOOMS.map(([value, label]) => new Option(label, value)), custom);
  zoomSelect.addEventListener('change', () => { if (ctx.doc && zoomSelect.value !== 'custom') viewer().currentScaleValue = zoomSelect.value; });
  const zoomOut = iconButton('minus', `Zoom out — ${shortcut('ctrl+-')}`, () => ctx.reader.zoom(-1));
  const zoomIn = iconButton('plus', `Zoom in — ${shortcut('ctrl+=')}`, () => ctx.reader.zoom(1));
  const zoom = el('div', 'pdf-zoombox');
  zoom.append(zoomOut, zoomSelect, zoomIn);

  const rotate = (by) => { if (ctx.doc) viewer().pagesRotation = (viewer().pagesRotation + by + 360) % 360; };
  right.append(pageWrap, zoom);
  if (compact) {
    right.append(iconButton('expand', 'Open in the reader', () => ctx.onOpenFull?.(ctx.path, viewer()?.currentPageNumber || 1)));
  } else {
    right.append(
      iconButton('rotate', 'Rotate clockwise', () => rotate(90)),
      iconButton('search', `Find in this PDF — ${shortcut('ctrl+f')}`, () => find.open()),
      iconButton('more', 'More', (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        menu(box.left, box.bottom + 4, [
          { label: 'Rotate anticlockwise', run: () => rotate(-90) },
          { label: 'Dark pages', checked: root.classList.contains('is-dark-pages'), run: () => setDark(!root.classList.contains('is-dark-pages')) },
          '-',
          { label: 'Copy link to this page', run: () => copyLink(viewer()?.currentPageNumber || 1) },
          ...(ctx.editing?.menuEntries(box.left, box.bottom + 4) || []),
          '-',
          // As Obsidian's More options and the office bars' (officeExport.js): the file, with its marks, saved elsewhere.
          { label: 'Save a copy…', run: async () => { try { const done = await api.office.save(ctx.path, 'pdf', null); if (done) setStatus(`Exported ${done.name} to ${done.folder}`); } catch (error) { setStatus(`Couldn't save a copy — ${plainError(error)}`); } } },
          { label: REVEAL, run: () => api.vault.reveal(ctx.path) },
          { label: 'Open in default app', run: () => api.vault.openExternal(ctx.path).catch(() => {}) },
        ]);
      }),
    );
  }
  bar.append(left, tools, right);

  // --- dark pages: the page colours inverted, pictures and all, for reading at night -------------
  function setDark(on) {
    root.classList.toggle('is-dark-pages', on);
    store(DARK, on);
  }
  if (!compact) root.classList.toggle('is-dark-pages', stored(DARK));

  /** `[[paper.pdf#page=8]]`: the same link a note uses to embed or open the PDF at that page. */
  async function copyLink(page) {
    await navigator.clipboard.writeText(`[[${nameOf(ctx.path)}#page=${page}]]`);
    setStatus(`Copied a link to page ${page}`);
  }

  const find = compact ? null : findBar(ctx, iconButton);
  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    ctx.eventBus.on('pagechanging', ({ pageNumber }) => {
      if (document.activeElement !== pageBox) pageBox.value = String(pageNumber);
      ctx.sidebar?.current(pageNumber);
    });
    ctx.eventBus.on('scalechanging', ({ scale, presetValue }) => {
      const preset = ZOOMS.find(([value]) => value === presetValue || Number(value) === scale);
      if (preset) zoomSelect.value = preset[0];
      else { custom.textContent = `${Math.round(scale * 100)}%`; zoomSelect.value = 'custom'; }
    });
    ctx.eventBus.on('rotationchanging', () => ctx.sidebar?.rotated());
  }

  return {
    find,
    copyLink,
    tools,
    setName(path) { name.textContent = nameOf(path); name.title = compact ? 'Open in the reader' : path; },
    loaded(doc) {
      wire();
      pageCount.textContent = `/ ${doc.numPages}`;
      pageBox.value = '1';
      pageBox.style.width = `${String(doc.numPages).length + 1.5}ch`;
      if (sideToggle && stored(SIDEBAR)) ctx.sidebar.toggle(true);
    },
    reset() { pageBox.value = ''; pageCount.textContent = ''; find?.close(); },
    sidebarShown(on) { sideToggle?.classList.toggle('is-on', on); store(SIDEBAR, on); },
  };
}

/** Find in the PDF: ⌘F, Enter for the next match and ⇧Enter for the one before, Esc to close. */
function findBar(ctx, button) {
  const box = el('div', 'pdf-find');
  box.hidden = true;
  const field = el('input', 'pdf-find-field');
  field.type = 'search';
  field.placeholder = 'Find in this PDF';
  field.setAttribute('aria-label', 'Find in this PDF');
  const count = el('span', 'pdf-find-count');
  const option = (label, title) => {
    const b = el('button', 'pdf-find-opt', label);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); search(''); field.focus(); });
    return b;
  };
  const caseOpt = option('Aa', 'Match case');
  const wordOpt = option('W', 'Whole words');
  box.append(field, count, caseOpt, wordOpt,
    button('up', `Previous — ${k('⇧⏎', 'Shift+Enter')}`, () => search('again', true)),
    button('down', 'Next — ⏎', () => search('again', false)),
    button('close', 'Close — Esc', () => close()));
  ctx.stage.append(box);

  function search(type, previous = false) {
    if (!ctx.doc) return;
    ctx.eventBus.dispatch('find', {
      source: box, type, query: field.value, findPrevious: previous, highlightAll: true,
      caseSensitive: caseOpt.getAttribute('aria-pressed') === 'true',
      entireWord: wordOpt.getAttribute('aria-pressed') === 'true',
      matchDiacritics: false,
    });
  }
  field.addEventListener('input', () => search(''));
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); search('again', event.shiftKey); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  });

  let wired = false;
  function wire() {
    if (wired || !ctx.eventBus) return;
    wired = true;
    const show = ({ current, total }) => {
      count.textContent = !field.value ? '' : total ? `${current} of ${total}` : 'No matches';
    };
    ctx.eventBus.on('updatefindmatchescount', ({ matchesCount }) => show(matchesCount));
    ctx.eventBus.on('updatefindcontrolstate', ({ state, matchesCount }) => {
      box.classList.toggle('is-missing', state === 1 && Boolean(field.value));
      if (matchesCount) show(matchesCount);
    });
  }

  function close() {
    if (box.hidden) return;
    box.hidden = true;
    ctx.eventBus?.dispatch('findbarclose', { source: box });
    ctx.scroll.focus({ preventScroll: true });
  }
  return {
    open() {
      wire();
      box.hidden = false;
      // A word selected on the page is what you meant to look for.
      const picked = String(getSelection() || '').trim();
      if (picked && picked.length < 80 && ctx.scroll.contains(getSelection().anchorNode)) field.value = picked;
      field.focus();
      field.select();
      if (field.value) search('');
    },
    again(previous) { if (box.hidden) this.open(); else search('again', previous); },
    close,
  };
}
