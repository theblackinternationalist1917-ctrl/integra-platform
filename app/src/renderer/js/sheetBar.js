/*
 * The spreadsheet's bars, in the PDF and Word readers' parts and styles:
 *
 *                    Format ▾  │  B I U  │  ≡ ≡ ≡                 100% ▾   🔍   ⋯
 *   [B4]  ƒx  =SUM(B2:B3)
 *   ...the grid...
 *   Sheet1  Sheet2  +                                       Sum 1,550  Average 775  Count 2
 *
 * The name box takes an address (or a range) to go to. The totals are of the selection's numbers,
 * as Excel's status bar shows them.
 */

import { el, nameOf } from './pdfLib.js';
import { iconButton } from './pdfBar.js';
import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';
import { QUICK, general } from './sheetFormat.js';
import { key, rowOf, colOf, inputOf } from './sheetBook.js';
import { valueOf } from './sheetCalc.js';
import { fitLine, dropdown, popover, swatches, menuButton } from './officeBar.js';
import { exportButton } from './officeExport.js';
import { sheetPage, sheetCopies } from './sheetExport.js';
import { parseAddress } from './sheetFormula.js';
import { REVEAL } from './platform.js';

export const ZOOMS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];

export function sheetBar(ctx, { top, formulaRow, foot }) {
  const shortcut = (combo) => formatCombo(combo, ctx.api.platform);
  const keep = (b) => { b.addEventListener('mousedown', (e) => e.preventDefault()); return b; };

  // --- the top bar ------------------------------------------------------------------------------
  const left = el('div', 'pdf-bar-left');
  const name = el('div', 'pdf-name');
  left.append(name);
  const tools = el('div', 'office-tools sheet-tools');
  const mark = (label, title, which, combo) => {
    const b = keep(el('button', `tb-button pdf-tb docx-mark docx-${which}`, label));
    b.type = 'button';
    b.title = `${title} — ${shortcut(combo)}`;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', () => ctx.toggle(which));
    return b;
  };
  const marks = el('div', 'docx-group');
  marks.append(mark('B', 'Bold', 'bold', 'ctrl+b'), mark('I', 'Italic', 'italic', 'ctrl+i'), mark('U', 'Underline', 'underline', 'ctrl+u'));
  // The number format, each choice shown with what 1234.5 (or today) looks like in it.
  const SAMPLE = { General: '1234.5', '#,##0.00': '1,234.50', '#,##0': '1,235', '0%': '12%', '0.00%': '12.34%', '$#,##0.00': '$1,234.50', 'm/d/yyyy': '3/15/2026', 'mmmm d, yyyy': 'March 15, 2026', 'h:mm AM/PM': '6:00 PM', '@': 'abc' };
  const fmt = dropdown({ cls: 'sheet-format', title: 'Number format', placeholder: 'General',
    items: () => QUICK.map(([label, code]) => ({ label: `${label}${SAMPLE[code] ? `   ${SAMPLE[code]}` : ''}`, value: code })),
    pick: (code) => { ctx.setFormat(code); ctx.grid.scroller.focus(); } });
  const aligns = el('div', 'docx-group');
  aligns.dataset.join = ''; // one pill with the marks
  const LINES = { left: ['M4 6h16', 'M4 10h10', 'M4 14h16', 'M4 18h10'], center: ['M4 6h16', 'M7 10h10', 'M4 14h16', 'M7 18h10'], right: ['M4 6h16', 'M10 10h10', 'M4 14h16', 'M10 18h10'] };
  for (const which of ['left', 'center', 'right']) {
    const b = keep(el('button', `tb-button pdf-tb sheet-align sheet-align-${which}`));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'tb-icon');
    for (const d of LINES[which]) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path); }
    b.append(svg);
    b.type = 'button';
    b.title = `Align ${which}`;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => ctx.setAlign(which));
    aligns.append(b);
  }
  // Wrap and merge, at the end of the alignments as in Excel's Alignment group.
  const icon = (paths) => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'tb-icon'); for (const d of paths) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path); } return svg; };
  const tool = (cls, title, paths, run) => { const b = keep(el('button', `tb-button pdf-tb ${cls}`)); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); b.append(icon(paths)); b.addEventListener('click', run); return b; };
  aligns.append(
    tool('sheet-wrap', 'Wrap text', ['M4 6h16', 'M4 12h13a3 3 0 0 1 0 6h-4', 'M15 16l-2 2 2 2', 'M4 18h5'], () => ctx.toggleWrap()),
    tool('sheet-merge', 'Merge cells (or unmerge)', ['M4 5h16v14H4z', 'M12 5v4', 'M12 15v4', 'M7 12h10', 'M9 10l-2 2 2 2', 'M15 10l2 2-2 2'], () => ctx.merge()));
  // Text colour and fill in one panel of swatches, at the end of the marks.
  const COLOURS = ['#000000', '#404040', '#7f7f7f', '#bfbfbf', '#ffffff', '#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0', '#c8102e'];
  const FILLS = ['#f2f2f2', '#d9d9d9', '#fce4d6', '#fff2cc', '#e2efda', '#ddebf7', '#ede7f6', '#f8cbad', '#ffe699', '#c6e0b4', '#bdd7ee', '#cdac6a', '#ffc000', '#92d050', '#00b0f0', '#c8102e'];
  const colour = el('button', 'tb-button pdf-tb docx-mark docx-color', 'A');
  colour.setAttribute('aria-label', 'Text colour and fill');
  marks.append(keep(Object.assign(colour, {
    type: 'button', title: 'Text colour and fill',
    onclick: (event) => swatches(event.currentTarget, [
      { title: 'Text colour', none: 'Automatic', colours: COLOURS.map((c) => [c, c, c]), pick: (c) => ctx.setColor(c) },
      { title: 'Fill', none: 'No fill', colours: FILLS.map((c) => [c, c, c]), pick: (c) => ctx.setFill(c) },
    ]),
  })));
  // Insert, as Excel's: rows and columns, AutoSum, the date, a sheet from another file.
  const sheetPick = el('input');
  sheetPick.type = 'file';
  sheetPick.accept = '.csv,.tsv,.xlsx,text/csv';
  sheetPick.addEventListener('change', () => { const f = sheetPick.files[0]; sheetPick.value = ''; if (f) ctx.importSheet(f); });
  const insert = el('div', 'docx-group');
  insert.dataset.join = '';
  insert.dataset.priority = '0';
  insert.append(menuButton({ label: 'Insert', title: 'Insert rows, columns, a function, the date or a sheet', cls: 'sheet-insert', items: () => [
    { label: 'Rows above', run: () => ctx.insertRows(false) },
    { label: 'Rows below', run: () => ctx.insertRows(true) },
    { label: 'Columns left', run: () => ctx.insertCols(false) },
    { label: 'Columns right', run: () => ctx.insertCols(true) },
    '-',
    ...[['Sum', 'SUM'], ['Average', 'AVERAGE'], ['Count', 'COUNT'], ['Max', 'MAX'], ['Min', 'MIN']].map(([label, fn]) => ({ label, key: fn === 'SUM' ? 'Σ' : '', run: () => ctx.autoSum(fn) })),
    '-',
    { label: "Today's date", run: () => ctx.insertToday() },
    { label: 'Sheet from file…', disabled: ctx.book?.kind === 'csv', run: () => sheetPick.click() },
  ] }));
  // One line, in the Word editor's order and look: number format · marks and colour │ alignment, wrap, merge │ Insert.
  const sep = () => el('span', 'tb-sep docx-sep');
  const formats = el('div', 'docx-group');
  formats.append(fmt.el);
  formats.dataset.priority = '3';
  marks.dataset.priority = '3';
  // Undo is ⌘Z, as in the note toolbar; the line keeps to what formats.
  tools.append(formats, sep(), marks, sep(), aligns, sep(), insert);

  const right = el('div', 'pdf-bar-right');
  const zoomBox = dropdown({ cls: 'office-zoom', title: `Zoom — ${shortcut('ctrl+=')} / ${shortcut('ctrl+-')}`,
    items: () => ZOOMS.map((z) => ({ label: `${Math.round(z * 100)}%`, value: z })),
    pick: (z) => ctx.reader.setZoom(z) });
  zoomBox.set(1, '100%');
  // Find, as in the Word editor: the magnifier opens a field; Enter goes to the next match, ⇧Enter the one before.
  const find = el('input', 'sheet-find');
  find.type = 'search';
  find.placeholder = 'Find in this sheet';
  find.setAttribute('aria-label', 'Find in this sheet');
  find.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); findNext(find.value, e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { findPop?.close(); ctx.grid.scroller.focus(); }
  });
  let findPop = null;
  const findButton = iconButton('search', `Find in this sheet — ${shortcut('ctrl+f')}`, () => openFind());
  const openFind = () => { findPop = popover(findButton, find, 'is-find'); find.focus(); find.select(); };
  const exporter = exportButton(ctx, { page: async () => sheetPage(ctx), copies: sheetCopies(ctx) });
  const more = iconButton('more', 'More', async (event) => {
    const r = event.currentTarget.getBoundingClientRect();
    const files = /\.csv$/i.test(ctx.path || '') ? ctx.api.csvFile : ctx.api.xlsxFile;
    const kept = ctx.path ? await files.original(ctx.path).catch(() => null) : null;
    menu(r.left, r.bottom + 4, [
      ...exporter.more(r.left, r.bottom + 4), '-',
      { label: 'Revert to original', run: () => ctx.reader.revert(), disabled: !kept || !ctx.writable },
      '-',
      { label: 'Open in default app', run: async () => { await ctx.reader.flush(); await ctx.api.vault.openExternal(ctx.path); } },
      { label: REVEAL, run: () => ctx.api.vault.reveal(ctx.path) },
    ]);
  });
  const zoomWrap = el('div', 'pdf-zoombox');
  zoomWrap.append(zoomBox.el);
  right.append(zoomWrap, findButton, exporter.el, more);
  top.classList.add('office-bar');
  top.append(left, tools, right);
  fitLine(tools);

  // --- the formula row ----------------------------------------------------------------------------
  const box = el('input', 'sheet-namebox');
  box.setAttribute('aria-label', 'Go to cell');
  box.spellcheck = false;
  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { ctx.grid.scroller.focus(); bar.follow(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const [a, b] = box.value.trim().split(':').map(parseAddress);
    if (!a) { ctx.setStatus(`"${box.value}" is not a cell — try B4 or A1:C9`); return; }
    ctx.editing.select(a.r, a.c);
    if (b) ctx.editing.select(b.r, b.c, true);
    ctx.grid.scroller.focus();
  });
  const fx = el('span', 'sheet-fx', 'ƒx');
  const formula = el('input', 'sheet-formula');
  formula.setAttribute('aria-label', 'Cell contents');
  formula.spellcheck = false;
  formula.addEventListener('focus', () => { if (!ctx.beginFromBar()) formula.blur(); else ctx.editorValue(formula.value); });
  formula.addEventListener('input', () => ctx.editorValue(formula.value));
  formula.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); ctx.cancel(); bar.follow(); }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const s = ctx.grid.sel;
      if (ctx.commit()) ctx.editing.select(s.r + (e.key === 'Enter' ? 1 : 0), s.c + (e.key === 'Tab' ? 1 : 0));
    }
  });
  formula.addEventListener('blur', () => setTimeout(() => { if (ctx.isEditing() && !document.activeElement?.classList.contains('sheet-editor')) ctx.commit(); }, 0));
  formulaRow.append(box, fx, formula);

  // --- the foot: sheet tabs and totals --------------------------------------------------------------
  const tabs = el('div', 'sheet-tabs');
  const totals = el('div', 'sheet-totals');
  foot.append(tabs, totals);

  function drawTabs() {
    const book = ctx.book;
    tabs.hidden = !book || book.kind === 'csv';
    if (tabs.hidden) return;
    tabs.replaceChildren(...book.sheets.map((sheet, i) => {
      const tab = el('button', `sheet-tab${i === ctx.si ? ' is-on' : ''}${sheet.hidden ? ' is-hidden' : ''}`, sheet.name);
      tab.type = 'button';
      tab.addEventListener('click', () => ctx.showSheet(i));
      tab.addEventListener('dblclick', () => renameTab(tab, i));
      tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { label: 'Rename', run: () => renameTab(tab, i), disabled: !ctx.writable },
          { label: 'Delete sheet', run: () => ctx.deleteSheet(i), disabled: !ctx.writable || book.sheets.length < 2, danger: true },
        ]);
      });
      return tab;
    }), ...(ctx.writable ? [Object.assign(el('button', 'sheet-tab sheet-add', '+'), { type: 'button', title: 'Add a sheet', onclick: () => ctx.addSheet() })] : []));
  }
  function renameTab(tab, i) {
    if (!ctx.writable) return;
    const input = el('input', 'sheet-tab-rename');
    input.value = ctx.book.sheets[i].name;
    tab.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keepIt) => { if (done) return; done = true; if (keepIt) ctx.renameSheet(i, input.value); drawTabs(); };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  }

  function drawTotals() {
    const sheet = ctx.sheet();
    if (!sheet) { totals.replaceChildren(); return; }
    const { r1, r2, c1, c2 } = ctx.editing.norm();
    if (r1 === r2 && c1 === c2) { totals.replaceChildren(); return; }
    let sum = 0, count = 0, numbers = 0;
    for (const k of sheet.cells.keys()) {
      const r = rowOf(k), c = colOf(k);
      if (r < r1 || r > r2 || c < c1 || c > c2) continue;
      const v = valueOf(sheet, k);
      if (v == null || v === '') continue;
      count += 1;
      if (typeof v === 'number') { sum += v; numbers += 1; }
    }
    const parts = numbers ? [['Sum', general(sum)], ['Average', general(sum / numbers)], ['Count', String(count)]] : count ? [['Count', String(count)]] : [];
    totals.replaceChildren(...parts.map(([label, value]) => el('span', null, `${label} ${value}`)));
  }

  function findNext(query, dir) {
    const sheet = ctx.sheet();
    if (!query || !sheet) return;
    const q = query.toLowerCase();
    const keys = [...sheet.cells.keys()].sort((a, b) => a - b);
    const here = key(ctx.grid.sel.r, ctx.grid.sel.c);
    const matches = keys.filter((k) => (ctx.shownText(k) || '').toLowerCase().includes(q) || inputOf(ctx.book, sheet, k).toLowerCase().includes(q));
    if (!matches.length) { ctx.setStatus(`No "${query}" in ${sheet.name}`); return; }
    const next = dir > 0 ? matches.find((k) => k > here) ?? matches[0] : [...matches].reverse().find((k) => k < here) ?? matches[matches.length - 1];
    ctx.editing.select(rowOf(next), colOf(next));
  }

  const bar = {
    setName(path) { name.textContent = nameOf(path); name.title = path || ''; },
    setWritable(on) { tools.hidden = !on; formula.readOnly = !on; },
    zoomed(z) { zoomBox.set(z, `${Math.round(z * 100)}%`); },
    find: () => openFind(),
    tabs: drawTabs,
    hasFocus: () => document.activeElement === formula,
    /** While editing, the formula bar shows what is being typed; otherwise the active cell's contents. */
    formula(text, editingNow) { if (editingNow) { if (document.activeElement !== formula) formula.value = text; } else bar.follow(); },
    follow() {
      const book = ctx.book, sheet = ctx.sheet();
      if (!book || !sheet) return;
      const { r, c } = ctx.grid.sel;
      if (document.activeElement !== box) box.value = ctx.editing.label();
      if (!ctx.isEditing()) formula.value = inputOf(book, sheet, key(r, c));
      const xf = book.styles?.xf(sheet.cells.get(key(r, c))?.s || 0) || {};
      for (const which of ['bold', 'italic', 'underline']) top.querySelector(`.docx-${which}`).classList.toggle('is-on', Boolean(xf[which]));
      for (const which of ['left', 'center', 'right']) top.querySelector(`.sheet-align-${which}`).classList.toggle('is-on', xf.align === which);
      top.querySelector('.sheet-wrap').classList.toggle('is-on', Boolean(xf.wrap));
      top.querySelector('.sheet-merge').classList.toggle('is-on', ctx.merged());
      const code = xf.numFmt || 'General';
      const quick = QUICK.find(([, c]) => c === code);
      fmt.set(code, quick ? quick[0] : code);
      fmt.el.disabled = !book.styles;
      drawTotals();
    },
  };
  return bar;
}
