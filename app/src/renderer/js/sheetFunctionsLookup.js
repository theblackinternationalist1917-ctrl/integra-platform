/*
 * Worksheet functions that look values up in ranges: VLOOKUP, HLOOKUP, MATCH, INDEX, XLOOKUP,
 * RANK, ROWS and COLUMNS.
 */

import { E, Grid, isErr, firstError, num, text, bool, scalar, numbers, criterion } from './sheetValues.js';

/**
 * Where `v` is in `list`, or -1.
 *   mode 0: an exact match (text ignoring case, with * and ? as wildcards);
 *   mode 1: in a list sorted ascending, the last entry ≤ v;
 *   mode -1: in a list sorted descending, the last entry ≥ v.
 */
function find(list, v, mode = 0) {
  const key = (x) => (typeof x === 'string' ? x.toLowerCase() : x);
  if (mode === 0) {
    const wildcard = typeof v === 'string' && /[*?]/.test(v) ? criterion(v) : null;
    return list.findIndex((x) => (wildcard ? wildcard(x) : key(x) === key(v)));
  }
  let best = -1;
  for (let i = 0; i < list.length; i += 1) {
    const x = list[i];
    if (x == null || typeof x !== typeof v) continue;      // text and numbers are never compared
    const inOrder = mode > 0 ? key(x) <= key(v) : key(x) >= key(v);
    if (inOrder) best = i;
    else if (mode > 0) break;                               // sorted ascending: nothing later can match
  }
  return best;
}

const column = (grid, i) => grid.rows.map((row) => row[i] ?? null);
const notFound = (v) => E.na(`${text(scalar(v))} was not found`);

/** VLOOKUP (`vertical`: keys down the first column) or HLOOKUP (keys across the first row). */
const lookup = (vertical) => (v, table, index, approximate) => {
  v = scalar(v);
  const i = num(scalar(index));
  if (!(table instanceof Grid)) return E.value('Needs a table');
  if (isErr(v) || isErr(i)) return isErr(v) ? v : i;
  const keys = vertical ? column(table, 0) : table.rows[0];
  // Approximate match unless the fourth argument is FALSE, as in Excel.
  const mode = approximate === undefined || bool(scalar(approximate)) === true ? 1 : 0;
  const at = find(keys, v, mode);
  if (at < 0) return E.na(`${text(v)} was not found`);
  const found = vertical ? table.rows[at]?.[i - 1] : table.rows[i - 1]?.[at];
  return found === undefined ? E.ref() : found;
};

export const LOOKUP = {
  VLOOKUP: lookup(true),
  HLOOKUP: lookup(false),
  MATCH: (v, range, type) => {
    const list = range instanceof Grid ? [...range.values()] : [range];
    const at = find(list, scalar(v), type === undefined ? 1 : num(scalar(type)));
    return at < 0 ? notFound(v) : at + 1;
  },
  INDEX: (range, r, c) => {
    if (!(range instanceof Grid)) return E.value('Needs a range');
    let row = num(scalar(r ?? 1));
    let col = c === undefined ? 1 : num(scalar(c));
    const error = firstError(row, col);
    if (error) return error;
    // INDEX(A1:E1, 3) on a single row means its third column.
    if (range.height === 1 && c === undefined) [row, col] = [1, row];
    const v = range.rows[row - 1]?.[col - 1];
    return v === undefined ? E.ref() : v;
  },
  XLOOKUP: (v, keys, results, missing) => {
    if (!(keys instanceof Grid) || !(results instanceof Grid)) return E.value('Needs ranges');
    const at = find([...keys.values()], scalar(v), 0);
    if (at < 0) return missing === undefined ? notFound(v) : scalar(missing);
    // Keys in a column return from the results' rows; keys in a row, from its columns.
    return keys.width === 1 ? (results.rows[at]?.[0] ?? null) : (results.rows[0]?.[at] ?? null);
  },
  ROWS: (g) => (g instanceof Grid ? g.height : 1),
  COLUMNS: (g) => (g instanceof Grid ? g.width : 1),
  RANK: (v, range, order) => {
    const n = num(scalar(v));
    const ns = numbers([range]);
    const error = firstError(n, ns);
    if (error) return error;
    const descending = order === undefined || num(scalar(order)) === 0;
    const at = [...ns].sort((a, b) => (descending ? b - a : a - b)).indexOf(n);
    return at < 0 ? E.na() : at + 1;
  },
};
