/*
 * Working out a workbook's formulas.
 *
 * Every formula is worked out again after each change — on demand, each cell once, its inputs
 * first — rather than through a dependency graph: a notes app's sheets are small enough that this
 * costs a few milliseconds, and there is no graph to keep in step with edits. Cells are visited
 * row by row, so the usual chains (each row adding to the one above) never recurse deeply.
 *
 * A formula using a function Integra does not have keeps the value the file was saved with, and
 * the cell says so (`estimated`), instead of turning into #NAME? in a file that was fine.
 */

import { parse, MAX_ROWS, MAX_COLS } from './sheetFormula.js';
import { FUNCTIONS, Err, E, Grid, isErr, num, text, bool } from './sheetFunctions.js';

export const key = (r, c) => r * MAX_COLS + c;
export const rowOf = (k) => Math.floor(k / MAX_COLS);
export const colOf = (k) => k % MAX_COLS;
const RANGE_CELLS = 4_000_000;
const CYCLE = () => new Err('#CYCLE!', 'This formula depends on its own value');

/** A missing function, carried up so the cell can fall back on the value saved in the file. */
class Unsupported extends Err {
  constructor(name) { super('#NAME?', `Integra cannot work out ${name} yet`); this.unsupported = name; }
}

function compare(a, b) {
  // Excel's order across kinds: numbers < text < booleans; a blank is 0 beside a number, "" beside text.
  if (a == null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b == null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const rank = (v) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') return a.localeCompare(b, undefined, { sensitivity: 'accent' });
  return a === b ? 0 : a < b ? -1 : 1;
}
const ARITH = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => (b === 0 ? E.div() : a / b), '^': (a, b) => { const v = a ** b; return Number.isFinite(v) ? v : E.num(); } };
const COMPARE = { '=': (d) => d === 0, '<>': (d) => d !== 0, '<': (d) => d < 0, '>': (d) => d > 0, '<=': (d) => d <= 0, '>=': (d) => d >= 0 };
const first = (v) => (v instanceof Grid ? (v.rows[0]?.[0] ?? null) : v);

/** Work out every formula in `book`; results land in each sheet's `values`. */
export function recalc(book) {
  const memo = book.sheets.map(() => new Map());
  const visiting = new Set();

  const sheetIndex = (name, home) => {
    if (name == null) return home;
    const i = book.sheets.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
    return i;
  };

  function cellValue(si, r, c) {
    const sheet = book.sheets[si];
    const k = key(r, c);
    const cell = sheet.cells.get(k);
    if (!cell) return null;
    if (cell.f == null) return cell.v ?? null;
    const m = memo[si];
    if (m.has(k)) return m.get(k);
    const id = `${si}:${k}`;
    if (visiting.has(id)) return CYCLE();
    visiting.add(id);
    let value;
    try {
      cell.ast ||= parse(cell.f);
      value = first(evaluate(cell.ast, si));
      if (value == null) value = 0;
      if (typeof value === 'number' && !Number.isFinite(value)) value = E.num();
    } catch (error) {
      value = error instanceof RangeError ? new Err('#NUM!', 'Too deeply nested to work out') : new Err('#NAME?', error.message);
    }
    visiting.delete(id);
    cell.estimated = value instanceof Unsupported && cell.cached !== undefined ? value.why : null;
    if (cell.estimated) value = cell.cached;
    m.set(k, value);
    return value;
  }

  function rangeOf(node, si) {
    const s = sheetIndex(node.sheet, si);
    if (s < 0) return E.ref();
    const sheet = book.sheets[s];
    let { r: r1, c: c1 } = node.a, { r: r2, c: c2 } = node.b;
    if (r1 > r2) [r1, r2] = [r2, r1];
    if (c1 > c2) [c1, c2] = [c2, c1];
    // A whole column or row stops where the sheet's data does.
    if (node.whole === 'col' || r2 === MAX_ROWS - 1) r2 = Math.min(r2, sheet.maxRow());
    if (node.whole === 'row' || c2 === MAX_COLS - 1) c2 = Math.min(c2, sheet.maxCol());
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > RANGE_CELLS) return E.num('The range is too large to work with');
    const rows = [];
    for (let r = r1; r <= r2; r += 1) {
      const row = [];
      for (let c = c1; c <= c2; c += 1) row.push(cellValue(s, r, c));
      rows.push(row);
    }
    return new Grid(rows);
  }

  function evaluate(node, si) {
    switch (node.t) {
      case 'num': case 'str': case 'bool': return node.v;
      case 'err': return new Err(node.v);
      case 'blank': return null;
      case 'ref': {
        const s = sheetIndex(node.sheet, si);
        return s < 0 ? E.ref() : cellValue(s, node.r, node.c);
      }
      case 'range': return rangeOf(node, si);
      case 'name': {
        const def = book.names?.get(node.v.toLowerCase());
        if (!def) return E.name(`Nothing is called ${node.v}`);
        try { return evaluate(def.ast ||= parse(def.text), def.sheet ?? si); } catch { return E.name(`${node.v} could not be read`); }
      }
      case 'neg': { const v = num(first(evaluate(node.a, si))); return isErr(v) ? v : -v; }
      case 'pct': { const v = num(first(evaluate(node.a, si))); return isErr(v) ? v : v / 100; }
      case 'bin': return binary(node, si);
      case 'fn': return call(node, si);
      default: return E.value();
    }
  }

  function binary(node, si) {
    const a = first(evaluate(node.a, si)), b = first(evaluate(node.b, si));
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (node.op === '&') return text(a) + text(b);
    if (COMPARE[node.op]) return COMPARE[node.op](compare(a, b));
    const x = num(a), y = num(b);
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    return ARITH[node.op](x, y);
  }

  /** An argument as a function sees it: a reference or range as a Grid, anything else as its value. */
  function arg(node, si) {
    if (node.t === 'ref') {
      const s = sheetIndex(node.sheet, si);
      return s < 0 ? E.ref() : new Grid([[cellValue(s, node.r, node.c)]]);
    }
    return evaluate(node, si);
  }
  const test = (node, si) => { const v = first(evaluate(node, si)); return isErr(v) ? v : bool(v); };

  function call(node, si) {
    const { name, args } = node;
    const at = (i) => (args[i] ? evaluate(args[i], si) : null);
    switch (name) {
      case 'IF': {
        const c = test(args[0] || { t: 'blank' }, si);
        if (isErr(c)) return c;
        if (c) return args[1] ? at(1) : true;
        return args[2] ? at(2) : false;
      }
      case 'IFS': {
        for (let i = 0; i + 1 < args.length; i += 2) {
          const c = test(args[i], si);
          if (isErr(c)) return c;
          if (c) return at(i + 1);
        }
        return E.na('No condition was true');
      }
      case 'IFERROR': case 'IFNA': {
        const v = first(at(0));
        const caught = isErr(v) && !(v instanceof Unsupported) && (name === 'IFERROR' || v.code === '#N/A');
        return caught ? at(1) : v;
      }
      case 'CHOOSE': {
        const i = num(first(at(0)));
        if (isErr(i)) return i;
        return i >= 1 && i < args.length ? at(Math.floor(i)) : E.value('The choice is out of range');
      }
      case 'SWITCH': {
        const v = first(at(0));
        if (isErr(v)) return v;
        let i = 1;
        for (; i + 1 < args.length; i += 2) if (compare(v, first(at(i))) === 0) return at(i + 1);
        return i < args.length ? at(i) : E.na('No case matched');
      }
      case 'AND': case 'OR': {
        let seen = 0, result = name === 'AND';
        for (const a of args) {
          const v = arg(a, si);
          for (const x of v instanceof Grid ? v.values() : [v]) {
            if (isErr(x)) return x;
            if (x == null || (typeof x === 'string' && v instanceof Grid)) continue;
            const b = bool(x);
            if (isErr(b)) return b;
            seen += 1;
            result = name === 'AND' ? result && b : result || b;
          }
        }
        return seen ? result : E.value('Nothing to test');
      }
      default: {
        const fn = FUNCTIONS[name];
        if (!fn) return new Unsupported(name);
        const values = args.map((a) => arg(a, si));
        const failed = values.find((v) => v instanceof Unsupported);
        if (failed) return failed;
        return fn(...values);
      }
    }
  }

  for (const [si, sheet] of book.sheets.entries()) {
    sheet.values = memo[si];
    const keys = [...sheet.cells.keys()].filter((k) => sheet.cells.get(k).f != null).sort((a, b) => a - b);
    for (const k of keys) cellValue(si, rowOf(k), colOf(k));
  }
}

/** A cell's worked-out value (or its constant). */
export function valueOf(sheet, k) {
  const cell = sheet.cells.get(k);
  if (!cell) return null;
  return cell.f != null ? (sheet.values?.get(k) ?? null) : (cell.v ?? null);
}
