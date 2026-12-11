/*
 * A workbook in memory: sheets of cells, what a cell shows, and the edits that change them.
 *
 * A cell is `{ v, f, s }` — a constant, or a formula (without its `=`), and a style index —
 * plus what the file gave it: `cached` (the value it was saved with) and `raw` (its own XML, so
 * a cell nobody touched is written back exactly as it was read; sheetXlsx.js). Cells are replaced,
 * never changed in place, so undo can hold on to the old ones.
 *
 * Styles belong to the file (`book.styles`, sheetXlsx.js): `xf(s)` describes one and `derive(s,
 * change)` returns the index of one like it with a change. A CSV has none.
 */

import { parse, restructure, address } from './sheetFormula.js';
import { recalc, key, rowOf, colOf, valueOf } from './sheetCalc.js';
import { isErr, text as asText } from './sheetFunctions.js';
import { formatNumber, serialOf, isDateCode } from './sheetFormat.js';

export { key, rowOf, colOf };

export class Sheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map();
    this.widths = new Map(); // column → width in Excel's character units
    this.colAttrs = new Map(); // column → its other attributes in the file (style, hidden)
    this.wideCols = []; // <col> spans too wide to list column by column, written back as they were
    this.defaultWidth = null;
    this.rows = new Map(); // row → attributes kept from the file
    this.merges = [];
    this.values = new Map();
    this.changed = false;
    this.ops = []; // inserted and deleted rows and columns, replayed over the rest of the sheet's XML
  }
  maxRow() { let m = 0; for (const k of this.cells.keys()) m = Math.max(m, rowOf(k)); return m; }
  maxCol() { let m = 0; for (const k of this.cells.keys()) m = Math.max(m, colOf(k)); return m; }
}

export class Book {
  constructor({ sheets = [], styles = null, names = null, kind = 'xlsx' } = {}) {
    this.sheets = sheets;
    this.styles = styles;
    this.names = names;
    this.kind = kind;
  }
  recalc() { recalc(this); }
}

/** A typed entry as the cell it makes: a formula, a number (with the format it was typed in), TRUE/FALSE, or text. */
export function readInput(input) {
  const s = String(input ?? '');
  if (s === '') return null;
  if (s.startsWith("'")) return { v: s.slice(1) };
  if (s.startsWith('=') && s.length > 1) { parse(s.slice(1)); return { f: s.slice(1) }; }
  const t = s.trim();
  if (/^(true|false)$/i.test(t)) return { v: /^true$/i.test(t) };
  let m = /^([-+]?)(\$?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(%?)$/.exec(t);
  if (m) {
    const n = Number(m[1] + m[3].replace(/,/g, '')) / (m[4] ? 100 : 1);
    const decimals = (m[3].split('.')[1] || '').length;
    const format = m[4] ? (decimals ? `0.${'0'.repeat(decimals)}%` : '0%') : m[2] ? '$#,##0.00' : m[3].includes(',') ? (decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0') : null;
    return { v: n, format };
  }
  if (/^[-+]?\d*\.?\d+e[-+]?\d+$/i.test(t)) return { v: Number(t) };
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t) || /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) {
    const iso = t.includes('-');
    const [y, mo, d] = iso ? [Number(m[1]), Number(m[2]), Number(m[3])] : [Number(m[3].length === 2 ? `20${m[3]}` : m[3]), Number(m[1]), Number(m[2])];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return { v: serialOf(y, mo, d), format: iso ? 'yyyy-mm-dd' : 'm/d/yyyy' };
  }
  return { v: s };
}

/** What a cell holds, for editing: `=formula`, or its constant as it would be typed. */
export function inputOf(book, sheet, k) {
  const cell = sheet.cells.get(k);
  if (!cell) return '';
  if (cell.f != null) return `=${cell.f}`;
  const v = cell.v;
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    const code = book.styles?.xf(cell.s).numFmt;
    if (code && isDateCode(code)) return formatNumber(v, /h|s/i.test(code) ? 'm/d/yyyy h:mm' : 'm/d/yyyy');
    if (code && /%/.test(code)) return `${Number((v * 100).toPrecision(12))}%`;
    return String(Number(v.toPrecision(15)));
  }
  // Text that would be read as something else if typed back (a number, a formula) keeps its apostrophe.
  let read = { f: '' };
  try { read = readInput(v); } catch { /* a formula that would not parse: still not text */ }
  return read && (read.f != null || typeof read.v !== 'string') ? `'${v}` : v;
}

/** What a cell shows: its text, alignment, and its style's look. */
export function shown(book, sheet, k) {
  const cell = sheet.cells.get(k);
  if (!cell) return null;
  const value = valueOf(sheet, k);
  const xf = book.styles?.xf(cell.s) || {};
  let textOut, align;
  if (isErr(value)) { textOut = value.code; align = 'center'; }
  else if (typeof value === 'number') { textOut = formatNumber(value, xf.numFmt); align = 'right'; }
  else if (typeof value === 'boolean') { textOut = value ? 'TRUE' : 'FALSE'; align = 'center'; }
  else { textOut = value == null ? '' : asText(value); align = 'left'; }
  const kind = typeof value === 'number' ? 'number' : 'text';
  return { text: textOut, kind, align: xf.align || align, xf, error: isErr(value) ? value : null, estimated: cell.estimated || null };
}

// --- edits ------------------------------------------------------------------------------------------
/**
 * The cell made by typing `input` over `old`: its style kept, and a number typed in a format
 * (12%, $4.50, 3/15/2026) given that format if the cell had none. Throws on a formula it cannot read.
 */
export function typed(book, old, input) {
  const read = readInput(input);
  if (!read) return old?.s ? { s: old.s } : null;
  const cell = { s: old?.s || 0 };
  if (read.f != null) cell.f = read.f; else cell.v = read.v;
  // Without styles (a CSV) a date or an amount would lose the way it was written: it stays text.
  if (read.format && !book.styles) cell.v = String(input).trim();
  if (read.format && book.styles && /^General$/i.test(book.styles.xf(cell.s).numFmt || 'General')) cell.s = book.styles.derive(cell.s, { numFmt: read.format });
  return cell;
}

/** Replace cells: `changes` is `[[sheetIndex, key, cell|null]]`. Returns the inverse, for undo. */
export function apply(book, changes) {
  const inverse = [];
  for (const [si, k, cell] of changes) {
    const sheet = book.sheets[si];
    inverse.push([si, k, sheet.cells.get(k) || null]);
    if (cell) sheet.cells.set(k, cell); else sheet.cells.delete(k);
    sheet.changed = true;
  }
  return inverse.reverse();
}

/** The whole book's cells, for undoing what moves everything (inserting and deleting rows and columns). */
export function snapshot(book) {
  return book.sheets.map((s) => ({ sheet: s, cells: new Map(s.cells), widths: new Map(s.widths), colAttrs: new Map(s.colAttrs), rows: new Map(s.rows), merges: [...s.merges], ops: [...s.ops], changed: s.changed, name: s.name }));
}
export function restore(book, snap) {
  book.sheets = snap.map((x) => x.sheet);
  for (const x of snap) Object.assign(x.sheet, { cells: x.cells, widths: x.widths, colAttrs: x.colAttrs, rows: x.rows, merges: x.merges, ops: x.ops, changed: x.changed, name: x.name });
}

const moveMap = (map, axis, at, count) => {
  const out = new Map();
  for (const [k, v] of map) {
    if (k < at) out.set(k, v);
    else if (count > 0 || k >= at - count) out.set(k + count, v);
  }
  return out;
};

/** Insert (`count` > 0) or delete (`count` < 0) rows (axis 'r') or columns ('c') at `at` on sheet `si`. */
export function restructureBook(book, si, axis, at, count) {
  const target = book.sheets[si];
  // Formulas everywhere follow: references into the moved part move, references into a deleted part are #REF!.
  for (const sheet of book.sheets) {
    const home = sheet.name;
    for (const [k, cell] of sheet.cells) {
      if (cell.f == null) continue;
      const f = restructure(cell.f, { sheet: target.name, home, axis, at, count });
      if (f !== cell.f || cell.shared != null) { sheet.cells.set(k, { ...cell, f, ast: null, raw: null, shared: null }); sheet.changed = true; }
    }
  }
  for (const def of book.names?.values() || []) { def.text = restructure(def.text, { sheet: target.name, home: target.name, axis, at, count }); def.ast = null; def.changed = true; }
  const cells = new Map();
  for (const [k, cell] of target.cells) {
    let r = rowOf(k), c = colOf(k);
    const v = axis === 'r' ? r : c;
    if (count < 0 && v >= at && v < at - count) continue;
    if (v >= at) { if (axis === 'r') r += count; else c += count; }
    cells.set(key(r, c), cell.shared != null ? { ...cell, raw: null, shared: null } : cell);
  }
  target.cells = cells;
  if (axis === 'r') target.rows = moveMap(target.rows, axis, at, count);
  else { target.widths = moveMap(target.widths, axis, at, count); target.colAttrs = moveMap(target.colAttrs, axis, at, count); }
  target.merges = target.merges.flatMap((m) => {
    const lo = m[axis === 'r' ? 'r1' : 'c1'], hi = m[axis === 'r' ? 'r2' : 'c2'];
    const fix = (v, edge) => (v < at ? v : count > 0 ? v + count : v >= at - count ? v + count : edge);
    const a = fix(lo, at), b = fix(hi, at - 1);
    if (b < a) return [];
    return [{ ...m, [axis === 'r' ? 'r1' : 'c1']: a, [axis === 'r' ? 'r2' : 'c2']: b }];
  });
  target.ops.push({ axis, at, count });
  target.changed = true;
}

/** A cell's address with its sheet, for messages and the formula bar: `B4`, or `Sheet2!B4`. */
export const nameOf = (book, si, k, withSheet = false) => (withSheet && book.sheets.length > 1 ? `${book.sheets[si].name}!` : '') + address(rowOf(k), colOf(k));
