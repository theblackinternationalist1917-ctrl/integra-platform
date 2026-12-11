/*
 * Worksheet functions on text and on dates. Dates are Excel serial numbers (days since
 * 1899-12-30, with the time as a fraction); sheetFormat.js converts them.
 */

import { serialOf, dateOf, formatNumber } from './sheetFormat.js';
import { E, firstError, num, text, bool, scalar, flat } from './sheetValues.js';
import { numeric } from './sheetFunctionsMath.js';

/** A function of text arguments: each is read as text, and an error is passed on. */
const onText = (fn) => (...args) => {
  const values = args.map((a) => text(scalar(a)));
  return firstError(...values) || fn(...values);
};

/** How many characters LEFT/RIGHT take: one when left out. */
const countOf = (n) => (n === undefined ? 1 : num(scalar(n)));

/** FIND (case matters) and SEARCH (case ignored): where `needle` starts in `haystack`, counting from 1. */
const locate = (ignoreCase) => (needle, haystack, start) => {
  const fold = (v) => {
    const t = text(scalar(v));
    return ignoreCase && typeof t === 'string' ? t.toLowerCase() : t;   // an error passes through as it is
  };
  const [a, b] = [fold(needle), fold(haystack)];
  const from = start === undefined ? 1 : num(scalar(start));
  const error = firstError(a, b, from);
  if (error) return error;
  const at = b.indexOf(a, from - 1);
  return at < 0 ? E.value(`"${a}" was not found`) : at + 1;
};

function substitute(s, from, to, nth) {
  const [t, f, r] = [s, from, to].map((v) => text(scalar(v)));
  const error = firstError(t, f, r);
  if (error) return error;
  if (nth === undefined) return f ? t.split(f).join(r) : t;
  // Only the nth occurrence is replaced.
  let seen = 0;
  const literal = new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
  return t.replace(literal, (match) => (++seen === num(scalar(nth)) ? r : match));
}

/** Today as a date serial (no time). */
function today() {
  const now = new Date();
  return serialOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** EDATE: the same day `months` later, or the month's last day if it is shorter. */
function addMonths(serial, months) {
  const { y, m, d } = dateOf(serial);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return serialOf(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(d, lastDay));
}

export const TEXT = {
  LEN: onText((s) => s.length),
  UPPER: onText((s) => s.toUpperCase()),
  LOWER: onText((s) => s.toLowerCase()),
  PROPER: onText((s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase())),
  TRIM: onText((s) => s.trim().replace(/ {2,}/g, ' ')),
  LEFT: (s, n) => {
    const t = text(scalar(s));
    const k = countOf(n);
    return firstError(t, k) || t.slice(0, Math.max(0, k));
  },
  RIGHT: (s, n) => {
    const t = text(scalar(s));
    const k = countOf(n);
    return firstError(t, k) || (k <= 0 ? '' : t.slice(-k));
  },
  MID: (s, start, n) => {
    const t = text(scalar(s));
    const i = num(scalar(start));
    const k = num(scalar(n));
    return firstError(t, i, k) || (i < 1 ? E.value() : t.substr(i - 1, Math.max(0, k)));
  },
  CONCAT: (...args) => {
    const parts = flat(args).map(text);
    return firstError(...parts) || parts.join('');
  },
  CONCATENATE: (...args) => {
    const parts = args.map((a) => text(scalar(a)));
    return firstError(...parts) || parts.join('');
  },
  TEXTJOIN: (delimiter, skipEmpty, ...args) => {
    const parts = flat(args).map(text);
    const separator = text(scalar(delimiter));
    const skip = bool(scalar(skipEmpty)) === true;
    return firstError(separator, ...parts) || parts.filter((p) => !(skip && p === '')).join(separator);
  },
  REPT: (s, n) => {
    const t = text(scalar(s));
    const k = num(scalar(n));
    return firstError(t, k) || t.repeat(Math.max(0, Math.floor(k)));
  },
  SUBSTITUTE: substitute,
  FIND: locate(false),
  SEARCH: locate(true),
  EXACT: (a, b) => text(scalar(a)) === text(scalar(b)),
  VALUE: (v) => num(scalar(v)),
  TEXT: (v, format) => {
    const f = text(scalar(format));
    v = scalar(v);
    return firstError(v, f) || (typeof v === 'number' ? formatNumber(v, f) : text(v));
  },

  TODAY: () => today(),
  NOW: () => {
    const now = new Date();
    return today() + (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
  },
  DATE: (y, m, d) => {
    const [year, month, day] = [y, m, d].map((v) => num(scalar(v)));
    // Excel reads a two-digit-style year below 1900 as an offset from 1900: DATE(24, 1, 1) is 1924.
    return firstError(year, month, day) || serialOf(year < 1900 ? year + 1900 : year, month, day);
  },
  YEAR: numeric((s) => dateOf(s).y),
  MONTH: numeric((s) => dateOf(s).m),
  DAY: numeric((s) => dateOf(s).d),
  WEEKDAY: numeric((s) => ((Math.floor(s) + 6) % 7) + 1),   // 1 = Sunday, as Excel's default
  DAYS: numeric((a, b) => Math.floor(a) - Math.floor(b)),
  EDATE: numeric(addMonths),
};
