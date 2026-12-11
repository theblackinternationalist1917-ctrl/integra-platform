/*
 * The spreadsheet's Home and Insert tools beyond the marks (sheetCommands.js has those): text and
 * fill colour, wrapping, merging cells, Excel's AutoSum (Sum, Average, Count, Min, Max), today's date,
 * and a sheet brought in from another file (a CSV, a TSV or an Excel workbook's first sheet). Each is
 * one undo step.
 */

import { key, rowOf, colOf, typed, Sheet } from './sheetBook.js';
import { valueOf } from './sheetCalc.js';
import { address } from './sheetFormula.js';
import { readCsv } from './sheetCsv.js';
import { readWorkbook } from './sheetXlsx.js';
import { Parts } from './docxZip.js';

const parseXml = (text) => new DOMParser().parseFromString(text, 'application/xml');

export function sheetInsert(ctx) {
  const norm = () => ctx.editing.norm();
  const look = () => { const s = ctx.grid.sel; return ctx.book.styles?.xf(ctx.sheet().cells.get(key(s.r, s.c))?.s || 0) || {}; };
  const styled = (change) => {
    if (!ctx.book.styles) { ctx.setStatus('A CSV file keeps text only — export it as Excel to keep formatting'); return; }
    ctx.format(change);
  };
  ctx.setColor = (color) => styled({ color });
  ctx.setFill = (fill) => styled({ fill });
  ctx.toggleWrap = () => styled({ wrap: !look().wrap });
  ctx.wrapped = () => Boolean(look().wrap);

  /** Merge the selection (keeping its top-left value, as Excel does), or unmerge the merge the cursor is in. */
  ctx.merge = () => {
    const sheet = ctx.sheet();
    const { r1, r2, c1, c2 } = norm();
    const meets = (m) => m.r1 <= r2 && m.r2 >= r1 && m.c1 <= c2 && m.c2 >= c1;
    if (r1 === r2 && c1 === c2) {
      if (!sheet.merges.some(meets)) { ctx.setStatus('Select the cells to merge'); return; }
      ctx.restructure(() => { sheet.merges = sheet.merges.filter((m) => !meets(m)); sheet.changed = true; });
      return;
    }
    ctx.restructure(() => {
      sheet.merges = sheet.merges.filter((m) => !meets(m));
      sheet.merges.push({ r1, c1, r2, c2 });
      for (const k of [...sheet.cells.keys()]) {
        const r = rowOf(k), c = colOf(k);
        if (r >= r1 && r <= r2 && c >= c1 && c <= c2 && (r !== r1 || c !== c1)) sheet.cells.delete(k);
      }
      sheet.changed = true;
    });
  };
  ctx.merged = () => { const { r, c } = ctx.grid.sel; return ctx.sheet().merges.some((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2); };

  /**
   * AutoSum, as Excel's: on one cell, the numbers just above it (or, if none, just left of it); on a
   * selection, a total under each of its columns.
   */
  ctx.autoSum = (fn = 'SUM') => {
    const sheet = ctx.sheet();
    const number = (r, c) => r >= 0 && c >= 0 && typeof valueOf(sheet, key(r, c)) === 'number';
    const { r1, r2, c1, c2 } = norm();
    const changes = [];
    const put = (r, c, formula) => changes.push([ctx.si, key(r, c), typed(ctx.book, sheet.cells.get(key(r, c)), formula)]);
    let land;
    if (r1 === r2 && c1 === c2) {
      let top = r1;
      while (number(top - 1, c1)) top -= 1;
      if (top < r1) put(r1, c1, `=${fn}(${address(top, c1)}:${address(r1 - 1, c1)})`);
      else {
        let left = c1;
        while (number(r1, left - 1)) left -= 1;
        put(r1, c1, `=${fn}(${left < c1 ? `${address(r1, left)}:${address(r1, c1 - 1)}` : ''})`);
      }
      land = [r1, c1];
    } else {
      for (let c = c1; c <= c2; c += 1) put(r2 + 1, c, `=${fn}(${address(r1, c)}:${address(r2, c)})`);
      land = [r2 + 1, c1];
    }
    ctx.change(changes);
    ctx.editing.select(...land);
  };

  /** Today's date in the active cell, as Excel's ⌃; puts it: a date, shown as one. */
  ctx.insertToday = () => {
    const { r, c } = ctx.grid.sel;
    const d = new Date();
    ctx.change([[ctx.si, key(r, c), typed(ctx.book, ctx.sheet().cells.get(key(r, c)), `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`)]]);
  };

  /** A new sheet holding another file's: a CSV's or TSV's cells, or the first sheet of an Excel workbook. */
  ctx.importSheet = async (file) => {
    if (ctx.book.kind === 'csv') { ctx.setStatus('A CSV file holds one sheet — export it as Excel to add more'); return; }
    let from;
    try {
      from = /\.xlsx$/i.test(file.name)
        ? readWorkbook(new Parts(new Uint8Array(await file.arrayBuffer()), { required: '[Content_Types].xml', kind: 'a spreadsheet' }), parseXml).sheets[0]
        : readCsv(await file.text(), 'Imported', /\.tsv$/i.test(file.name) ? 'tsv' : 'csv').sheets[0];
    } catch (error) { ctx.setStatus(`${file.name} couldn't be read — ${error.message}`); return; }
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[[\]:*?/\\]/g, ' ').slice(0, 28).trim() || 'Imported';
    let name = base;
    for (let n = 2; ctx.book.sheets.some((s) => s.name.toLowerCase() === name.toLowerCase()); n += 1) name = `${base} ${n}`;
    ctx.restructure(() => {
      const sheet = new Sheet(name);
      // Values and formulas; the other file's styles are not this workbook's.
      for (const [k, cell] of from.cells) sheet.cells.set(k, cell.f != null ? { f: cell.f } : { v: cell.v });
      sheet.widths = new Map(from.widths || []);
      sheet.merges = [...(from.merges || [])];
      sheet.changed = true;
      ctx.book.sheets.push(sheet);
      ctx.showSheet(ctx.book.sheets.length - 1);
    });
  };
}
