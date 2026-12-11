/*
 * What the spreadsheet does to its cells besides typing: undo, the clipboard, fill, formats,
 * inserting and deleting rows and columns, and the sheets themselves.
 *
 * Copying puts the selection on the clipboard three ways: tab-separated text (for Excel, Numbers
 * and Google Sheets), an HTML table (which Integra's own paste turns into a markdown table in a
 * note), and, for a paste back into a sheet here, the cells themselves, formulas moved to where
 * they land.
 */

import { key, rowOf, colOf, apply, typed, snapshot, restore, restructureBook, shown, Sheet } from './sheetBook.js';
import { shift, renameSheet } from './sheetFormula.js';
import { parseCsv } from './sheetCsv.js';
import { toWidth } from './sheetGrid.js';

const CELL_LIMIT = 200000;
const BAD_NAME = /[[\]:*?/\\]/;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function sheetCommands(ctx) {
  const done = [], undone = [];
  let clip = null;

  // --- undo ----------------------------------------------------------------------------------------
  function after() { ctx.book.recalc(); ctx.grid.refresh(); ctx.follow(); ctx.changed(); }
  ctx.change = (changes) => {
    done.push({ cells: apply(ctx.book, changes) });
    undone.length = 0;
    after();
  };
  /** An edit that moves everything (rows, columns, sheets): the whole book is kept, before and after. */
  ctx.restructure = (fn) => {
    const before = snapshot(ctx.book);
    if (fn() === false) return;
    done.push({ before, after: snapshot(ctx.book), si: ctx.si });
    undone.length = 0;
    after();
  };
  function step(from, to) {
    const entry = from.pop();
    if (!entry) return;
    if (entry.cells) to.push({ cells: apply(ctx.book, entry.cells) });
    else if (entry.width != null) { const now = ctx.sheet().widths.get(entry.width); setWidth(entry.width, entry.before); to.push({ width: entry.width, before: now }); }
    else { restore(ctx.book, from === done ? entry.before : entry.after); to.push(entry); ctx.showSheet(Math.min(entry.si, ctx.book.sheets.length - 1)); }
    after();
  }
  const setWidth = (c, w) => { if (w == null) ctx.sheet().widths.delete(c); else ctx.sheet().widths.set(c, w); ctx.sheet().changed = true; };
  ctx.widthChanged = (c, before) => { done.push({ width: c, before }); undone.length = 0; ctx.sheet().changed = true; ctx.changed(); };

  // --- the selection's cells ------------------------------------------------------------------------------
  /** Every (r, c) of the selection worth touching: a whole row or column stops where the data does. */
  function* cellsOf({ r1, r2, c1, c2 }, { existing = false } = {}) {
    const sheet = ctx.sheet();
    const sel = ctx.grid.sel;
    if (sel.whole || existing || (r2 - r1 + 1) * (c2 - c1 + 1) > CELL_LIMIT) {
      for (const k of [...sheet.cells.keys()]) { const r = rowOf(k), c = colOf(k); if (r >= r1 && r <= r2 && c >= c1 && c <= c2) yield [r, c]; }
      return;
    }
    for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) yield [r, c];
  }

  ctx.clear = () => {
    const sheet = ctx.sheet();
    const changes = [...cellsOf(ctx.editing.norm(), { existing: true })].map(([r, c]) => {
      const old = sheet.cells.get(key(r, c));
      return [ctx.si, key(r, c), old?.s ? { s: old.s } : null];
    });
    if (changes.length) ctx.change(changes);
  };

  /** ⌘D / ⌘R: the first row (column) of the selection copied over the rest, formulas moved. */
  function fill(down) {
    const sheet = ctx.sheet();
    let { r1, r2, c1, c2 } = ctx.editing.norm();
    if (down && r1 === r2) r1 -= 1;
    if (!down && c1 === c2) c1 -= 1;
    if (r1 < 0 || c1 < 0) return;
    const changes = [];
    for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) {
      if (down ? r === r1 : c === c1) continue;
      const src = sheet.cells.get(down ? key(r1, c) : key(r, c1));
      const moved = src ? { s: src.s, ...(src.f != null ? { f: shift(src.f, down ? r - r1 : 0, down ? 0 : c - c1) } : { v: src.v }) } : null;
      changes.push([ctx.si, key(r, c), moved]);
    }
    ctx.change(changes);
  }

  // --- formats --------------------------------------------------------------------------------------------
  function format(change) {
    if (!ctx.book.styles) { ctx.setStatus('A CSV file keeps text only — save as .xlsx to keep formatting'); return; }
    const sheet = ctx.sheet();
    const changes = [];
    for (const [r, c] of cellsOf(ctx.editing.norm())) {
      const k = key(r, c), old = sheet.cells.get(k);
      changes.push([ctx.si, k, { ...(old || {}), s: ctx.book.styles.derive(old?.s || 0, change), raw: null }]);
    }
    if (changes.length) ctx.change(changes);
  }
  const look = () => { const s = ctx.grid.sel; return ctx.book.styles?.xf(ctx.sheet().cells.get(key(s.r, s.c))?.s || 0) || {}; };
  ctx.format = format;
  ctx.toggle = (mark) => format({ [mark]: !look()[mark] });
  ctx.setFormat = (numFmt) => format({ numFmt });
  ctx.setAlign = (align) => format({ align: look().align === align ? null : align });

  ctx.fitColumn = (c) => {
    const sheet = ctx.sheet();
    let px = 0;
    for (const k of sheet.cells.keys()) if (colOf(k) === c) px = Math.max(px, ctx.grid.measure13(shown(ctx.book, sheet, k)?.text || ''));
    const before = sheet.widths.get(c);
    setWidth(c, px ? toWidth(px + 14, ctx.grid.digit) : null);
    ctx.grid.refresh();
    ctx.widthChanged(c, before);
  };

  // --- rows and columns -------------------------------------------------------------------------------------
  function structure(axis, insert, side = 0) {
    const sheet = ctx.sheet();
    if (sheet.anchored) { ctx.setStatus('This sheet has tables, charts or comments tied to its cells — insert and delete rows and columns in Excel'); return; }
    const { r1, r2, c1, c2 } = ctx.editing.norm();
    const [lo, hi] = axis === 'r' ? [r1, r2] : [c1, c2];
    const count = hi - lo + 1;
    ctx.restructure(() => restructureBook(ctx.book, ctx.si, axis, insert ? lo + side * count : lo, insert ? count : -count));
  }
  ctx.insertRows = (below) => structure('r', true, below ? 1 : 0);
  ctx.deleteRows = () => structure('r', false);
  ctx.insertCols = (right) => structure('c', true, right ? 1 : 0);
  ctx.deleteCols = () => structure('c', false);

  // --- sheets ---------------------------------------------------------------------------------------------------
  const taken = (name, except) => ctx.book.sheets.some((s) => s !== except && s.name.toLowerCase() === name.toLowerCase());
  ctx.addSheet = () => ctx.restructure(() => {
    let n = ctx.book.sheets.length + 1;
    while (taken(`Sheet${n}`)) n += 1;
    const sheet = new Sheet(`Sheet${n}`);
    sheet.changed = true;
    ctx.book.sheets.push(sheet);
    ctx.showSheet(ctx.book.sheets.length - 1);
  });
  ctx.renameSheet = (si, name) => {
    const sheet = ctx.book.sheets[si];
    name = String(name || '').trim();
    if (!name || name === sheet.name) return;
    if (name.length > 31 || BAD_NAME.test(name) || /^'|'$/.test(name)) { ctx.setStatus('A sheet name has at most 31 characters and none of [ ] : * ? / \\'); return; }
    if (taken(name, sheet)) { ctx.setStatus(`There is already a sheet called ${name}`); return; }
    ctx.restructure(() => {
      const from = sheet.name;
      for (const s of ctx.book.sheets) for (const [k, cell] of s.cells) {
        if (cell.f == null) continue;
        const f = renameSheet(cell.f, from, name);
        if (f !== cell.f) { s.cells.set(k, { ...cell, f, ast: null, raw: null }); s.changed = true; }
      }
      sheet.name = name;
    });
  };
  ctx.deleteSheet = (si) => {
    if (ctx.book.sheets.length < 2) return;
    ctx.restructure(() => {
      const [gone] = ctx.book.sheets.splice(si, 1);
      for (const s of ctx.book.sheets) for (const [k, cell] of s.cells) {
        if (cell.f == null) continue;
        const f = renameSheet(cell.f, gone.name, null);
        if (f !== cell.f) { s.cells.set(k, { ...cell, f, ast: null, raw: null }); s.changed = true; }
      }
      ctx.showSheet(Math.max(0, si - 1));
    });
  };

  // --- the clipboard ----------------------------------------------------------------------------------------------
  function copy(event, cut = false) {
    if (ctx.isEditing()) return;
    event.preventDefault();
    const { r1, r2, c1, c2 } = ctx.editing.norm();
    const sheet = ctx.sheet();
    const lastR = ctx.grid.sel.whole ? Math.min(r2, sheet.maxRow()) : r2, lastC = ctx.grid.sel.whole ? Math.min(c2, sheet.maxCol()) : c2;
    const rows = [];
    const cells = [];
    for (let r = r1; r <= lastR; r += 1) {
      const row = [];
      for (let c = c1; c <= lastC; c += 1) {
        row.push(shown(ctx.book, sheet, key(r, c))?.text ?? '');
        const cell = sheet.cells.get(key(r, c));
        if (cell) cells.push([r - r1, c - c1, cell]);
      }
      rows.push(row);
    }
    const tsv = rows.map((row) => row.map((v) => (/[\t\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join('\t')).join('\n');
    const html = `<table>${rows.map((row, i) => `<tr>${row.map((v) => (i === 0 ? `<th>${esc(v)}</th>` : `<td>${esc(v)}</td>`)).join('')}</tr>`).join('')}</table>`;
    event.clipboardData.setData('text/plain', tsv);
    event.clipboardData.setData('text/html', html);
    clip = { tsv, cells, book: ctx.book, origin: { r: r1, c: c1 }, cut: cut ? { si: ctx.si, r1, c1 } : null };
    ctx.setStatus(cut ? 'Cut — paste to move' : `Copied ${rows.length * (rows[0]?.length || 0)} cells`);
  }
  function paste(event) {
    if (ctx.isEditing() || !ctx.writable) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const { r, c } = ctx.grid.sel;
    const sheet = ctx.sheet();
    const changes = [];
    if (clip && clip.tsv === text.replace(/\r\n/g, '\n')) {
      // Copied: formulas move with the cells. Cut: the cells move, and their formulas still point where they did.
      if (clip.cut) for (const [dr, dc] of clip.cells) changes.push([clip.cut.si, key(clip.cut.r1 + dr, clip.cut.c1 + dc), null]);
      for (const [dr, dc, cell] of clip.cells) {
        const moved = { s: clip.book === ctx.book ? cell.s : 0 };
        if (cell.f != null) moved.f = clip.cut ? cell.f : shift(cell.f, r - clip.origin.r, c - clip.origin.c);
        else moved.v = cell.v;
        changes.push([ctx.si, key(r + dr, c + dc), moved]);
      }
      if (clip.cut) clip = null;
    } else {
      try {
        parseCsv(text.replace(/\r\n/g, '\n').replace(/\n$/, ''), '\t').forEach((fields, dr) => fields.forEach((v, dc) => {
          const k = key(r + dr, c + dc);
          changes.push([ctx.si, k, typed(ctx.book, sheet.cells.get(k), v)]);
        }));
      } catch (error) { ctx.setStatus(`Couldn't paste: ${error.message}`); return; }
    }
    if (changes.length) ctx.change(changes);
  }
  ctx.grid.scroller.addEventListener('copy', (e) => copy(e));
  ctx.grid.scroller.addEventListener('cut', (e) => { if (ctx.writable) copy(e, true); });
  ctx.grid.scroller.addEventListener('paste', paste);

  // --- keys -------------------------------------------------------------------------------------------------------
  ctx.shortcut = (e) => {
    if (!(e.metaKey || e.ctrlKey)) return false;
    const k = e.key.toLowerCase();
    if (k === 'z') { step(e.shiftKey ? undone : done, e.shiftKey ? done : undone); return true; }
    if (k === 'y') { step(undone, done); return true; }
    if (!ctx.writable) return false;
    if (k === 'd') { fill(true); return true; }
    if (k === 'r') { fill(false); return true; }
    if (k === 'b' || k === 'i' || k === 'u') { ctx.toggle({ b: 'bold', i: 'italic', u: 'underline' }[k]); return true; }
    return false;
  };
  ctx.undo = () => step(done, undone);
  ctx.redo = () => step(undone, done);
  ctx.resetHistory = () => { done.length = 0; undone.length = 0; };
}
