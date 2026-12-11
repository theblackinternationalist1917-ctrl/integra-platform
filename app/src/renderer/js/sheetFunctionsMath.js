/*
 * Worksheet functions on numbers: totals and statistics, conditional totals (SUMIF and kin),
 * arithmetic and rounding, and the IS… / logic functions. See sheetValues.js for how values
 * are read; sheetFunctions.js gathers every category into one table.
 */

import { E, Grid, isErr, firstError, num, bool, scalar, flat, numbers, matching, pairsOf } from './sheetValues.js';

// --- Helpers that turn a plain calculation into a worksheet function ---------------------------

/** A function of one or two numbers: arguments are read as numbers, and an error is passed on. */
const numeric = (fn) => (a, b) => {
  const x = num(scalar(a));
  if (isErr(x)) return x;
  if (b === undefined) return fn(x);
  const y = num(scalar(b));
  return isErr(y) ? y : fn(x, y);
};

/** A function over every number among its arguments (SUM, AVERAGE, …). */
const overNumbers = (fn) => (...args) => {
  const ns = numbers(args);
  return isErr(ns) ? ns : fn(ns);
};

const sum = (ns) => ns.reduce((a, b) => a + b, 0);
const mean = (ns) => (ns.length ? sum(ns) / ns.length : E.div());

function variance(ns, sample) {
  if (ns.length < (sample ? 2 : 1)) return E.div();
  const m = sum(ns) / ns.length;
  return sum(ns.map((x) => (x - m) ** 2)) / (ns.length - (sample ? 1 : 0));
}

function median(ns) {
  if (!ns.length) return E.num();
  const sorted = [...ns].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

const deviation = (sample) => (ns) => {
  const v = variance(ns, sample);
  return isErr(v) ? v : Math.sqrt(v);
};

/** LARGE / SMALL: the k-th largest or smallest number in a range. */
const kth = (largest) => (range, k) => {
  const ns = numbers([range]);
  const n = num(scalar(k));
  if (isErr(ns)) return ns;
  if (isErr(n)) return n;
  const sorted = [...ns].sort((a, b) => (largest ? b - a : a - b));
  return n >= 1 && n <= sorted.length ? sorted[Math.ceil(n) - 1] : E.num();
};

/**
 * `n` rounded to `digits` places: 'half' away from zero (ROUND), 'up' away from zero, 'down'
 * toward zero. The 1e-9 nudges undo binary fractions: 2.675 is stored as 2.67499…, yet Excel,
 * like a person, rounds it to 2.68.
 */
function round(n, digits, how) {
  const factor = 10 ** digits;
  const x = n * factor;
  let r;
  if (how === 'up') r = Math.sign(x) * Math.ceil(Math.abs(x) - 1e-9);
  else if (how === 'down') r = Math.trunc(x);
  else r = Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
  return r / factor;
}
const rounding = (how) => (x, digits) => numeric((n, k) => round(n, k, how))(x, digits ?? 0);

// --- Conditional totals -----------------------------------------------------------------------

/** The numbers of `values` at the matched indices. */
const picked = (indices, values) => indices.map((i) => values[i]).filter((v) => typeof v === 'number');

/** SUMIF / AVERAGEIF: test `range` with `test`, total `totals` (or `range` itself) where it holds. */
const ifOne = (total) => (range, test, totals) => {
  const indices = matching([[range, test]]);
  if (isErr(indices)) return indices;
  return total(picked(indices, [...(totals instanceof Grid ? totals : range).values()]));
};

/** SUMIFS / AVERAGEIFS: total `totals` where every (range, test) pair holds. */
const ifAll = (total) => (totals, ...args) => {
  if (!(totals instanceof Grid)) return E.value('Needs a range');
  const indices = matching(pairsOf(args));
  if (isErr(indices)) return indices;
  return total(picked(indices, [...totals.values()]));
};

const count = (indices) => (isErr(indices) ? indices : indices.length);

// --- The functions ------------------------------------------------------------------------------

export const MATH = {
  SUM: overNumbers(sum),
  AVERAGE: overNumbers(mean),
  MIN: overNumbers((ns) => (ns.length ? Math.min(...ns) : 0)),
  MAX: overNumbers((ns) => (ns.length ? Math.max(...ns) : 0)),
  PRODUCT: overNumbers((ns) => ns.reduce((a, b) => a * b, 1)),
  MEDIAN: overNumbers(median),
  'STDEV.S': overNumbers(deviation(true)),
  'STDEV.P': overNumbers(deviation(false)),
  'VAR.S': overNumbers((ns) => variance(ns, true)),
  'VAR.P': overNumbers((ns) => variance(ns, false)),
  COUNT: (...args) => flat(args).filter((v) => typeof v === 'number').length,
  COUNTA: (...args) => flat(args).filter((v) => v != null && v !== '').length,
  COUNTBLANK: (...args) => flat(args).filter((v) => v == null || v === '').length,
  LARGE: kth(true),
  SMALL: kth(false),

  COUNTIF: (range, test) => count(matching([[range, test]])),
  COUNTIFS: (...args) => count(matching(pairsOf(args))),
  SUMIF: ifOne(sum),
  SUMIFS: ifAll(sum),
  AVERAGEIF: ifOne(mean),
  AVERAGEIFS: ifAll(mean),

  ABS: numeric(Math.abs),
  SQRT: numeric((x) => (x < 0 ? E.num('A negative square root') : Math.sqrt(x))),
  EXP: numeric(Math.exp),
  LN: numeric((x) => (x > 0 ? Math.log(x) : E.num())),
  LOG10: numeric((x) => (x > 0 ? Math.log10(x) : E.num())),
  LOG: (x, base) => numeric((n, b) => (n > 0 && b > 0 && b !== 1 ? Math.log(n) / Math.log(b) : E.num()))(x, base ?? 10),
  POWER: numeric((x, y) => x ** y),
  // Excel's MOD takes the sign of the divisor: MOD(-3, 2) is 1, where JavaScript's -3 % 2 is -1.
  MOD: numeric((x, y) => (y === 0 ? E.div() : x - y * Math.floor(x / y))),
  INT: numeric(Math.floor),
  SIGN: numeric(Math.sign),
  PI: () => Math.PI,
  RAND: () => Math.random(),
  RANDBETWEEN: numeric((lo, hi) => Math.floor(Math.random() * (Math.floor(hi) - Math.ceil(lo) + 1)) + Math.ceil(lo)),
  ROUND: rounding('half'),
  ROUNDUP: rounding('up'),
  ROUNDDOWN: rounding('down'),
  TRUNC: rounding('down'),

  NOT: (v) => {
    const b = bool(scalar(v));
    return isErr(b) ? b : !b;
  },
  // True when an odd number of the arguments are true; text in ranges is ignored.
  XOR: (...args) => {
    const values = flat(args).filter((v) => typeof v === 'number' || typeof v === 'boolean' || isErr(v));
    return firstError(...values) || values.filter((v) => bool(v)).length % 2 === 1;
  },
  ISBLANK: (v) => scalar(v) == null,
  ISNUMBER: (v) => typeof scalar(v) === 'number',
  ISTEXT: (v) => typeof scalar(v) === 'string',
  ISERROR: (v) => isErr(scalar(v)),
  ISNA: (v) => isErr(scalar(v)) && scalar(v).code === '#N/A',
  ISLOGICAL: (v) => typeof scalar(v) === 'boolean',
  N: (v) => {
    v = scalar(v);
    if (typeof v === 'number') return v;
    if (v === true) return 1;
    return isErr(v) ? v : 0;
  },
  NA: () => E.na('NA()'),
};

export { sum, numeric };
