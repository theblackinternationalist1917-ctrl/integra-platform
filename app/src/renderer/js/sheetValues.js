/*
 * The values a spreadsheet works with, and the rules for turning one kind into another.
 *
 * A value is a number, a string, a boolean, null (an empty cell) or an `Err`. A range argument
 * arrives as a `Grid` — rows of values — so a function can tell `SUM(A1:A3)` (text in the range
 * is skipped) from `SUM("3")` (text given directly is read as a number), as Excel does.
 *
 * The functions themselves are in sheetFunctionsMath.js, sheetFunctionsText.js and
 * sheetFunctionsLookup.js, gathered in sheetFunctions.js.
 */

import { general } from './sheetFormat.js';

/** An error value such as #DIV/0!, with a plain-language reason for the cell's tooltip. */
export class Err {
  constructor(code, why = '') { this.code = code; this.why = why; }
  toString() { return this.code; }
}
export const E = {
  div: () => new Err('#DIV/0!', 'Divided by zero'),
  value: (why = 'A value of the wrong kind') => new Err('#VALUE!', why),
  na: (why = 'No match') => new Err('#N/A', why),
  num: (why = 'A number out of range') => new Err('#NUM!', why),
  ref: () => new Err('#REF!', 'A reference to a cell that no longer exists'),
  name: (why) => new Err('#NAME?', why),
};
export const isErr = (v) => v instanceof Err;

/** The first error among `values`, if any: functions return it in place of a result. */
export const firstError = (...values) => values.find(isErr);

/** A range's values, as rows. */
export class Grid {
  constructor(rows) { this.rows = rows; }
  get height() { return this.rows.length; }
  get width() { return this.rows[0]?.length || 0; }
  *values() { for (const row of this.rows) yield* row; }
}

// --- Coercion ----------------------------------------------------------------------------------

/** A value as a number: "1,200" and "15%" read as numbers, other text is #VALUE!. */
export function num(v) {
  if (isErr(v)) return v;
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = String(v).trim();
  const percent = s.endsWith('%');
  const n = Number((percent ? s.slice(0, -1) : s).replace(/,/g, ''));
  if (s === '' || Number.isNaN(n)) return E.value(`"${s}" is not a number`);
  return percent ? n / 100 : n;
}

export function text(v) {
  if (isErr(v)) return v;
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return general(v);
  return String(v);
}

export function bool(v) {
  if (isErr(v)) return v;
  if (typeof v === 'boolean') return v;
  if (v == null) return false;
  if (typeof v === 'number') return v !== 0;
  const s = String(v).toUpperCase();
  if (s === 'TRUE' || s === 'FALSE') return s === 'TRUE';
  return E.value(`"${v}" is not TRUE or FALSE`);
}

/** A single value: a range given where one value is wanted counts as its top-left cell. */
export const scalar = (v) => (v instanceof Grid ? (v.rows[0]?.[0] ?? null) : v);

/** Every value among the arguments, ranges opened up. */
export const flat = (args) => args.flatMap((a) => (a instanceof Grid ? [...a.values()] : [a]));

/**
 * The numbers among the arguments: from ranges only real numbers; given directly, anything that
 * reads as one. An error in a range is returned instead; text given directly that is not a number
 * is skipped, or returned as an error when `strict`.
 */
export function numbers(args, { strict = false } = {}) {
  const out = [];
  for (const a of args) {
    if (a instanceof Grid) {
      for (const v of a.values()) {
        if (isErr(v)) return v;
        if (typeof v === 'number') out.push(v);
      }
    } else if (a != null) {
      const n = num(a);
      if (isErr(n)) {
        if (strict) return n;
        continue;
      }
      out.push(n);
    }
  }
  return out;
}

// --- Criteria (COUNTIF, SUMIF, MATCH with wildcards) ---------------------------------------------

const COMPARE_NUMBER = {
  '=': (a, n) => a === n, '<>': (a, n) => a !== n,
  '<': (a, n) => a < n, '>': (a, n) => a > n, '<=': (a, n) => a <= n, '>=': (a, n) => a >= n,
};
const COMPARE_ORDER = { '<': (o) => o < 0, '>': (o) => o > 0, '<=': (o) => o <= 0, '>=': (o) => o >= 0 };

/**
 * Excel's wildcards as a regular expression: * is any run of characters, ? any one character,
 * and ~* / ~? are a literal * and ?. Everything else matches itself.
 */
function wildcardPattern(text) {
  const escaped = text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/~\*/g, '\u0001')        // set the escaped wildcards aside…
    .replace(/~\?/g, '\u0002')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
    .replace(/\u0001/g, '\\*')        // …and put them back as literals
    .replace(/\u0002/g, '\\?');
  return new RegExp(`^${escaped}$`, 'is');
}

/** A test such as ">=10", "<>done", "app*" or 5, as COUNTIF and SUMIF read it. */
export function criterion(c) {
  if (typeof c === 'number' || typeof c === 'boolean') {
    return (v) => v === c || (typeof c === 'number' && typeof v === 'string' && Number(v) === c);
  }
  const [, operator = '=', rhs] = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(String(c ?? ''));

  // A number on the right compares numbers only.
  if (rhs.trim() !== '' && !Number.isNaN(Number(rhs))) {
    const n = Number(rhs);
    return (v) => (typeof v === 'number' ? COMPARE_NUMBER[operator](v, n) : operator === '<>');
  }

  const isEmpty = (v) => v == null || v === '';
  const pattern = wildcardPattern(rhs);
  const matches = (v) => typeof v === 'string' && pattern.test(v);
  if (operator === '=') return (v) => (rhs === '' ? isEmpty(v) : matches(v));
  if (operator === '<>') return (v) => (rhs === '' ? !isEmpty(v) : !matches(v));
  // <, >, <=, >= on text compare alphabetically, ignoring case.
  return (v) => typeof v === 'string' && COMPARE_ORDER[operator](v.localeCompare(rhs, undefined, { sensitivity: 'accent' }));
}

/** COUNTIFS/SUMIFS: the indices (row-major) of a range where every (range, test) pair holds. */
export function matching(pairs) {
  const [first] = pairs;
  if (!(first?.[0] instanceof Grid)) return E.value('Needs a range');
  const size = first[0].height * first[0].width;
  const tests = pairs.map(([range, c]) => [range instanceof Grid ? [...range.values()] : [range], criterion(scalar(c))]);
  if (tests.some(([values]) => values.length !== size)) return E.value('The ranges are different sizes');
  const out = [];
  for (let i = 0; i < size; i += 1) {
    if (tests.every(([values, test]) => test(values[i]))) out.push(i);
  }
  return out;
}

/** COUNTIFS-style arguments (range1, test1, range2, test2, …) as [range, test] pairs. */
export function pairsOf(args) {
  const out = [];
  for (let i = 0; i + 1 < args.length; i += 2) out.push([args[i], args[i + 1]]);
  return out;
}
