/*
 * The spreadsheet's grid on screen: headers, gridlines, the cells in view, the selection.
 *
 * Only what is on screen is drawn, again on each scroll frame, so a sheet of a hundred thousand
 * rows costs what one screenful does. The drawing layer is `position: sticky` inside the scroller,
 * so it never lags behind momentum scrolling; a spacer beside it gives the scrollbars their size.
 * Rows are one height; columns keep the widths the file gives them.
 */

import { el } from './pdfLib.js';
import { key, rowOf, colOf, shown } from './sheetBook.js';
import { colName } from './sheetFormula.js';

export const ROW_H = 22;
const HEAD_H = 24;
const HEAD_W = 46;
/**
 * Excel's column width — in widths of its default font's digit — as pixels, and back. The digit is
 * measured in the grid's own font, so a column holds the same number of digits here as in Excel.
 */
export const toPx = (w, digit = 7) => Math.round(w * digit + 5);
export const toWidth = (px, digit = 7) => Math.max(0, Math.round(((px - 5) / digit) * 100) / 100);

export function sheetGrid(host, { getBook, getSheet }) {
  const scroller = el('div', 'sheet-grid');
  scroller.tabIndex = 0;
  // For the app's shortcuts this is somewhere being typed into, so a capital letter starts an edit (keys.js).
  scroller.setAttribute('role', 'textbox');
  scroller.dataset.ownsTab = '';
  const layer = el('div', 'sheet-layer');
  const space = el('div', 'sheet-space');
  const cellsBox = el('div', 'sheet-cells');
  const lines = el('div', 'sheet-lines');
  const selBox = el('div', 'sheet-sel');
  const activeBox = el('div', 'sheet-active');
  const colHeads = el('div', 'sheet-colheads');
  const rowHeads = el('div', 'sheet-rowheads');
  const corner = el('div', 'sheet-corner');
  cellsBox.append(lines, selBox, activeBox);
  layer.append(cellsBox, colHeads, rowHeads, corner);
  scroller.append(layer, space);
  host.append(scroller);

  const g = {
    scroller, layer, cellsBox, zoom: 1,
    sel: { r: 0, c: 0, r2: 0, c2: 0 }, // active cell (r, c) and the far corner of the range (r2, c2)
    rows: 200, cols: 26,
    lefts: [0],
    get headW() { return HEAD_W * this.zoom; },
    get headH() { return HEAD_H * this.zoom; },
    get rowH() { return ROW_H * this.zoom; },
  };

  const pen = document.createElement('canvas').getContext('2d');
  const textWidth = new Map();
  /** How wide a text is in the grid's font at 100%, remembered. */
  g.measure13 = (text) => {
    if (!textWidth.has(text)) { if (textWidth.size > 5000) textWidth.clear(); textWidth.set(text, pen.measureText(text).width); }
    return textWidth.get(text);
  };
  function setFont() {
    const font = `13px ${getComputedStyle(scroller).fontFamily}`;
    if (font === g.font) return;
    g.font = pen.font = font;
    textWidth.clear();
    g.digit = pen.measureText('0').width || 7;
  }
  setFont();
  // On screen a column is never too narrow for its numbers: this font sets `$1,200.00` wider than
  // Calibri, and a correct workbook should not open as ###. The file's own widths are untouched.
  let need = new Map();
  function fitNumbers() {
    const book = getBook(), sheet = getSheet();
    need = new Map();
    if (!book || !sheet || sheet.cells.size > 50000) return;
    for (const k of sheet.cells.keys()) {
      const look = shown(book, sheet, k);
      if (look?.kind !== 'number' || g.mergeAt(rowOf(k), colOf(k))) continue;
      need.set(colOf(k), Math.max(need.get(colOf(k)) || 0, g.measure13(look.text) + 12));
    }
  }
  const widthOf = (sheet, c) => Math.max(toPx(sheet.widths.get(c) ?? sheet.defaultWidth ?? 8.43, g.digit), need.get(c) || 0) * g.zoom;
  /** Column left edges (prefix sums), rebuilt when widths or the sheet change. */
  function measure() {
    setFont();
    const sheet = getSheet();
    if (!sheet) return;
    const used = sheet.cells.size ? sheet.maxCol() : 0;
    const usedRows = sheet.cells.size ? sheet.maxRow() : 0;
    g.cols = Math.max(g.cols, used + 12, 26, g.sel.c + 4, g.sel.c2 + 4);
    g.rows = Math.max(g.rows, usedRows + 60, 200, g.sel.r + 20, g.sel.r2 + 20);
    g.lefts = [0];
    for (let c = 0; c < g.cols; c += 1) g.lefts.push(g.lefts[c] + widthOf(sheet, c));
    space.style.width = `${g.headW + g.lefts[g.cols]}px`;
    space.style.height = `${g.headH + g.rows * g.rowH}px`;
  }

  /** The column at x (in sheet pixels, headers excluded). */
  function colAt(x) {
    let lo = 0, hi = g.cols - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.lefts[mid] <= x) lo = mid; else hi = mid - 1; }
    return lo;
  }
  /** The cell under a pointer, or a header: `{ r, c }` with r or c -1 on the column or row headers. */
  g.hit = (clientX, clientY) => {
    const box = scroller.getBoundingClientRect();
    const x = clientX - box.left, y = clientY - box.top;
    const r = y < g.headH ? -1 : Math.min(g.rows - 1, Math.floor((y - g.headH + scroller.scrollTop) / g.rowH));
    const c = x < g.headW ? -1 : colAt(x - g.headW + scroller.scrollLeft);
    return { r, c, x, y };
  };
  /** A cell's box within the cells layer, in pixels. */
  g.rect = (r, c, r2 = r, c2 = c) => ({
    left: g.headW + g.lefts[Math.min(c, c2)] - scroller.scrollLeft,
    top: g.headH + Math.min(r, r2) * g.rowH - scroller.scrollTop,
    width: g.lefts[Math.max(c, c2) + 1] - g.lefts[Math.min(c, c2)],
    height: (Math.abs(r2 - r) + 1) * g.rowH,
  });
  const place = (node, rect) => Object.assign(node.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });

  /** The merged block that covers a cell, if any. */
  g.mergeAt = (r, c) => getSheet()?.merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) || null;

  let frame = 0;
  g.draw = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
  function draw() {
    const book = getBook(), sheet = getSheet();
    if (!book || !sheet) return;
    const vw = scroller.clientWidth, vh = scroller.clientHeight;
    layer.style.width = `${vw}px`;
    layer.style.height = `${vh}px`;
    space.style.marginTop = `${-vh}px`;
    const top = scroller.scrollTop, left = scroller.scrollLeft;
    const r0 = Math.floor(top / g.rowH), r1 = Math.min(g.rows - 1, Math.ceil((top + vh) / g.rowH));
    const c0 = colAt(left), c1 = colAt(left + vw);
    const font = `${13 * g.zoom}px`;

    // Gridlines and headers.
    const gridlines = [], heads = [], rheads = [];
    const lo = (a, b) => Math.min(a, b), hi = (a, b) => Math.max(a, b);
    const { r: sr, c: sc, r2: sr2, c2: sc2 } = g.sel;
    for (let c = c0; c <= c1; c += 1) {
      const x = g.headW + g.lefts[c + 1] - left;
      gridlines.push(Object.assign(el('div', 'sheet-vline'), { style: `left:${x - 1}px` }));
      const h = el('div', `sheet-colhead${c >= lo(sc, sc2) && c <= hi(sc, sc2) ? ' is-on' : ''}`, colName(c));
      Object.assign(h.style, { left: `${g.headW + g.lefts[c] - left}px`, width: `${g.lefts[c + 1] - g.lefts[c]}px`, height: `${g.headH}px`, fontSize: `${11 * g.zoom}px` });
      h.dataset.c = c;
      heads.push(h);
    }
    for (let r = r0; r <= r1; r += 1) {
      const y = g.headH + (r + 1) * g.rowH - top;
      gridlines.push(Object.assign(el('div', 'sheet-hline'), { style: `top:${y - 1}px` }));
      const h = el('div', `sheet-rowhead${r >= lo(sr, sr2) && r <= hi(sr, sr2) ? ' is-on' : ''}`, String(r + 1));
      Object.assign(h.style, { top: `${y - g.rowH}px`, height: `${g.rowH}px`, width: `${g.headW}px`, fontSize: `${11 * g.zoom}px` });
      h.dataset.r = r;
      rheads.push(h);
    }
    lines.replaceChildren(...gridlines);
    colHeads.replaceChildren(...heads);
    rowHeads.replaceChildren(...rheads);
    Object.assign(colHeads.style, { height: `${g.headH}px` });
    Object.assign(rowHeads.style, { width: `${g.headW}px` });
    Object.assign(corner.style, { width: `${g.headW}px`, height: `${g.headH}px` });

    // Cells: only those that exist, a row at a time; text runs on over empty neighbours, as in Excel.
    const out = [];
    const drawn = new Set();
    const cell = (r, c, rect, look) => {
      const node = el('div', `sheet-cell${look.error ? ' is-error' : ''}${look.estimated ? ' is-estimated' : ''}`);
      // A number too wide for its cell shows ###, as in Excel — never a number cut short.
      const fits = look.kind !== 'number' || g.measure13(look.text) * g.zoom <= rect.width - 10;
      const span = el('span', null, fits ? look.text : '#'.repeat(Math.max(1, Math.floor((rect.width - 10) / (g.digit * g.zoom)))));
      node.append(span);
      const { xf } = look;
      Object.assign(node.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, textAlign: look.align, fontSize: font });
      if (xf.bold) node.style.fontWeight = '600';
      if (xf.italic) node.style.fontStyle = 'italic';
      if (xf.underline || xf.strike) node.style.textDecoration = `${xf.underline ? 'underline' : ''} ${xf.strike ? 'line-through' : ''}`;
      if (xf.color && !/^#(000000|ffffff)$/i.test(xf.color)) node.style.color = xf.color;
      if (xf.fill) { node.style.background = xf.fill; node.classList.add('is-filled'); }
      if (xf.wrap) node.classList.add('is-wrap');
      if (look.error) node.title = `${look.error.code} — ${look.error.why || 'an error'}`;
      if (look.estimated) node.title = `${look.estimated}. Showing the value this file was saved with.`;
      out.push(node);
    };
    for (const m of sheet.merges) {
      if (m.r2 < r0 || m.r1 > r1 || m.c2 < c0 || m.c1 > c1) continue;
      const look = shown(book, sheet, key(m.r1, m.c1)) || { text: '', align: 'left', xf: {} };
      cell(m.r1, m.c1, g.rect(m.r1, m.c1, m.r2, m.c2), look);
      out[out.length - 1].classList.add('is-merged');
      for (let r = m.r1; r <= m.r2; r += 1) for (let c = m.c1; c <= m.c2; c += 1) drawn.add(key(r, c));
    }
    const byRow = new Map();
    for (const k of sheet.cells.keys()) {
      const r = rowOf(k);
      if (r < r0 || r > r1) continue;
      if (!byRow.has(r)) byRow.set(r, []);
      byRow.get(r).push(colOf(k));
    }
    for (const [r, cols] of byRow) {
      cols.sort((a, b) => a - b);
      cols.forEach((c, i) => {
        if (drawn.has(key(r, c))) return;
        const look = shown(book, sheet, key(r, c));
        if (!look || (look.text === '' && !look.xf.fill)) return;
        // Text spills right (or left, when right-aligned) into empty cells beside it, up to the next with content.
        let c2 = c;
        if (look.align === 'left' && !look.xf.wrap && typeof look.text === 'string') {
          const next = cols[i + 1] ?? Infinity;
          while (c2 + 1 < next && c2 + 1 <= c1 + 1 && c2 - c < 12 && !g.mergeAt(r, c2 + 1)) c2 += 1;
          const need = g.measure13(look.text) * g.zoom + 10;
          while (c2 > c && g.lefts[c2] - g.lefts[c] >= need) c2 -= 1;
        }
        if (c2 < c0 || c > c1) return;
        cell(r, c, g.rect(r, c, r, c2), look);
      });
    }
    // The selection's range and its active cell.
    const range = g.rect(sr, sc, sr2, sc2);
    place(selBox, range);
    selBox.hidden = sr === sr2 && sc === sc2;
    const m = g.mergeAt(sr, sc);
    place(activeBox, m ? g.rect(m.r1, m.c1, m.r2, m.c2) : g.rect(sr, sc));
    cellsBox.replaceChildren(lines, ...out, selBox, activeBox);
    g.onDraw?.();
  }

  /** Scroll so a cell is in view. */
  g.reveal = (r, c) => {
    measure();
    const vw = scroller.clientWidth - g.headW, vh = scroller.clientHeight - g.headH;
    const x0 = g.lefts[c], x1 = g.lefts[c + 1], y0 = r * g.rowH, y1 = y0 + g.rowH;
    if (x0 < scroller.scrollLeft) scroller.scrollLeft = x0;
    else if (x1 > scroller.scrollLeft + vw) scroller.scrollLeft = x1 - vw;
    if (y0 < scroller.scrollTop) scroller.scrollTop = y0;
    else if (y1 > scroller.scrollTop + vh) scroller.scrollTop = y1 - vh;
  };
  g.measure = measure;
  g.refresh = () => { setFont(); fitNumbers(); measure(); g.draw(); };
  g.setZoom = (z) => { g.zoom = z; g.refresh(); };

  scroller.addEventListener('scroll', () => {
    // Near the far edge, the sheet grows: there is always more room to scroll into.
    if (scroller.scrollTop + scroller.clientHeight * 2 > g.rows * g.rowH) { g.rows += 200; measure(); }
    if (scroller.scrollLeft + scroller.clientWidth * 2 > g.lefts[g.cols]) { g.cols += 10; measure(); }
    draw();
  });
  new ResizeObserver(() => g.draw()).observe(scroller);
  return g;
}
