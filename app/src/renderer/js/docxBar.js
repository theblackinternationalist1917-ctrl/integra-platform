/*
 * The Word reader's bar and its find bar, in the PDF reader's parts and styles. The editing tools
 * are the ribbon's row under it (docxRibbon.js).
 *
 *   1,204 WORDS   [the tools, docxRibbon.js]   ( Fit width▾ )  find  export  ⋯
 *
 * Find marks every match with the CSS Custom Highlight API: nothing is added to the document's
 * page, so a search can never become an edit.
 */

import { el, nameOf } from './pdfLib.js';
import { iconButton } from './pdfBar.js';
import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';
import { docxRibbon } from './docxRibbon.js';
import { fitLine, dropdown } from './officeBar.js';
import { exportButton } from './officeExport.js';
import { docxPage, docxCopies } from './docxExport.js';
import { offsetOf } from './docxView.js';
import { replaceText } from './docxModel.js';
import { REVEAL } from './platform.js';

export const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export function docxBar(ctx) {
  const { bar, api, setStatus } = ctx;
  const shortcut = (value) => formatCombo(value, api.platform);

  const left = el('div', 'pdf-bar-left');
  const name = el('div', 'pdf-name');
  left.append(name);

  // --- the editing tools: Word's Home tab, on this bar's one line between its two ends (docxRibbon.js) ------
  const ribbon = docxRibbon(ctx);
  bar.classList.add('office-bar');
  const tools = ribbon.row;
  const words = el('span', 'docx-words');

  // --- zoom, find, more -----------------------------------------------------------------------------
  const right = el('div', 'pdf-bar-right');
  const zoomLabel = (v) => (v === 'fit' ? 'Fit width' : `${Math.round(v * 100)}%`);
  const zoomBox = dropdown({ cls: 'office-zoom', title: `Zoom — ${shortcut('ctrl+=')} / ${shortcut('ctrl+-')}`,
    items: () => [{ label: 'Fit width', value: 'fit' }, '-', ...ZOOMS.map((z) => ({ label: zoomLabel(z), value: z }))],
    pick: (v) => ctx.reader.setZoom(v) });
  const exporter = exportButton(ctx, { page: () => docxPage(ctx), copies: docxCopies(ctx) });
  const zoom = el('div', 'pdf-zoombox');
  zoom.append(zoomBox.el);
  right.append(
    zoom,
    iconButton('search', `Find in this document — ${shortcut('ctrl+f')}`, () => find.open()),
    exporter.el,
    iconButton('more', 'More', async (event) => {
      const box = event.currentTarget.getBoundingClientRect();
      const kept = await api.docxFile.original(ctx.path).catch(() => null);
      menu(box.left, box.bottom + 4, [
        ...exporter.more(box.left, box.bottom + 4), '-',
        ...(ctx.writable ? [...ribbon.pageItems(), '-'] : []),
        { label: 'Revert to original', disabled: !kept || !ctx.writable, run: () => ctx.reader.revert() },
        '-',
        { label: REVEAL, run: () => api.vault.reveal(ctx.path) },
        { label: 'Open in default app', run: () => ctx.reader.flush().then(() => api.vault.openExternal(ctx.path)).catch(() => {}) },
      ]);
    }),
  );
  left.append(words);
  bar.append(left, tools, right);
  const tidy = fitLine(tools, { info: left });

  const find = findBar(ctx);
  let countTimer = 0;
  return {
    find,
    setName(path) { name.textContent = nameOf(path); name.title = path; },
    /** The style list for this document, and the tools shown only where it can be edited. */
    loaded(styles) {
      ribbon.styles(styles.list, styles.defaultId);
    },
    setWritable(on) { tools.hidden = !on; tidy(); },
    /** The bar following the selection: its paragraph's style, and whether it is bold, italic, underlined. */
    follow() {
      const id = ctx.editing.styleAtSelection();
      if (id === undefined) return;
      ribbon.showStyle(id);
      for (const which of ['bold', 'italic', 'underline']) tools.querySelector(`.docx-${which}`).classList.toggle('is-on', ctx.editing.marked(which));
      const range = ctx.shadow.getSelection?.()?.getRangeAt?.(0);
      const at = range && (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement);
      ribbon.follow(at);
    },
    /** The document's word count, beside its name (counted a moment after typing stops). */
    count() {
      clearTimeout(countTimer);
      countTimer = setTimeout(() => { const n = ctx.state ? ctx.commands.words() : 0; words.textContent = ctx.state ? `${n.toLocaleString()} word${n === 1 ? '' : 's'}` : ''; }, 400);
    },
    zoomed(value) { zoomBox.set(value, zoomLabel(value)); },
  };
}

/** Find in the document: ⌘F, Enter for the next match and ⇧Enter for the one before, Esc to close. */
function findBar(ctx) {
  const box = el('div', 'pdf-find');
  box.hidden = true;
  const field = el('input', 'pdf-find-field');
  field.type = 'search';
  field.placeholder = 'Find in this document';
  field.setAttribute('aria-label', 'Find in this document');
  const count = el('span', 'pdf-find-count');
  // Replace, as Word's Find and Replace: the match shown, or every match at once (one undo step).
  const with_ = el('input', 'pdf-find-field docx-replace-field');
  with_.type = 'text';
  with_.placeholder = 'Replace with';
  with_.setAttribute('aria-label', 'Replace with');
  const replaceOne = el('button', 'tb-button pdf-tb docx-replace', 'Replace');
  const replaceAll = el('button', 'tb-button pdf-tb docx-replace', 'All');
  for (const b of [replaceOne, replaceAll]) b.type = 'button';
  replaceOne.addEventListener('click', () => replace(false));
  replaceAll.addEventListener('click', () => replace(true));
  with_.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); replace(event.metaKey || event.ctrlKey); } if (event.key === 'Escape') close(); });
  box.append(field, count,
    iconButton('up', 'Previous — ⇧⏎', () => go(-1)),
    iconButton('down', 'Next — ⏎', () => go(1)),
    with_, replaceOne, replaceAll,
    iconButton('close', 'Close — Esc', () => close()));

  /** Where a match is in the document's units: `{ ix, from, to }`, or null if it is in a part shown, not edited. */
  function unitsOf(range) {
    const p = range.startContainer.parentElement?.closest('p[data-ix]');
    if (!p || p !== range.endContainer.parentElement?.closest('p[data-ix]') || ctx.state.paras.get(Number(p.dataset.ix)) !== p) return null;
    return { ix: Number(p.dataset.ix), from: offsetOf(p, range.startContainer, range.startOffset), to: offsetOf(p, range.endContainer, range.endOffset) };
  }
  async function replace(all) {
    if (!ctx.writable || !matches.length) return;
    const text = with_.value;
    if (!all) {
      const at = unitsOf(matches[Math.max(0, current)]);
      if (!at) { ctx.setStatus('That match is in a part shown, not edited, here'); return; }
      await ctx.editing.replaceUnits(at.ix, at.from, at.to, text);
    } else {
      const spots = matches.map(unitsOf).filter(Boolean).sort((a, b) => b.ix - a.ix || b.from - a.from);
      if (!spots.length) return;
      await ctx.editing.run((x) => { for (const s of spots) replaceText(x.P(s.ix), s.from, s.to, text); return null; }, { anywhere: true });
      ctx.setStatus(`Replaced ${spots.length} of ${matches.length}`);
    }
    search(false);
    if (matches.length) go(1);
  }
  ctx.stage.append(box);

  let matches = [], current = -1;
  const all = new Highlight(), now = new Highlight();
  CSS.highlights.set('docx-find', all);
  CSS.highlights.set('docx-find-current', now);

  function search(jump = true) {
    all.clear(); now.clear(); matches = []; current = -1;
    const query = field.value.toLocaleLowerCase();
    if (query && ctx.page) {
      const walker = document.createTreeWalker(ctx.page, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.data.toLocaleLowerCase();
        for (let at = text.indexOf(query); at !== -1; at = text.indexOf(query, at + query.length)) {
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + query.length);
          matches.push(range);
          all.add(range);
        }
      }
    }
    box.classList.toggle('is-missing', Boolean(query) && !matches.length);
    count.textContent = !query ? '' : matches.length ? `${matches.length} found` : 'No matches';
    if (matches.length && jump) go(1);
  }
  function go(by) {
    if (!matches.length) return;
    current = (current + by + matches.length) % matches.length;
    now.clear();
    now.add(matches[current]);
    count.textContent = `${current + 1} of ${matches.length}`;
    matches[current].startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }
  field.addEventListener('input', () => search());
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); go(event.shiftKey ? -1 : 1); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  });
  function close() {
    if (box.hidden) return;
    box.hidden = true;
    all.clear(); now.clear(); matches = [];
    ctx.page?.focus({ preventScroll: true });
  }
  return {
    open() {
      box.hidden = false;
      const picked = String(ctx.shadow.getSelection?.() || '').trim();
      if (picked && picked.length < 80) field.value = picked;
      field.focus();
      field.select();
      search();
    },
    close,
    /** After the page is drawn again, the matches point at nodes that are gone. */
    refresh() { if (!box.hidden) search(false); },
  };
}
