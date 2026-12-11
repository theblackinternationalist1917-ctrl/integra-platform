'use strict';
/*
 * Cron schedules for scheduled tasks: the standard five fields, parsed and stepped here
 * rather than taken from a package, because the whole of it is this file.
 *
 *   minute (0–59)  hour (0–23)  day of month (1–31)  month (1–12)  day of week (0–6, Sun = 0)
 *
 * Each field takes `*`, numbers, lists (`1,15`), ranges (`1-5`) and steps (`*∕15`, `9-17/2`);
 * months and days also take names (`jan`, `mon`). As in cron, when both day fields are
 * restricted a day matches either one. Times are local.
 */

const NAMES = {
  month: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  dow: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
};
const FIELDS = [
  ['minute', 0, 59], ['hour', 0, 23], ['dom', 1, 31], ['month', 1, 12], ['dow', 0, 6],
];

function value(text, field, min) {
  const names = NAMES[field];
  const i = names ? names.indexOf(text.toLowerCase()) : -1;
  if (i >= 0) return i + (field === 'month' ? 1 : 0);
  if (!/^\d+$/.test(text)) throw new Error(`“${text}” is not a ${field === 'dow' ? 'day' : field}`);
  const n = Number(text);
  return field === 'dow' && n === 7 ? 0 : n; // 7 is Sunday too
}

function parseField(text, [field, min, max]) {
  const out = new Set();
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText == null ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step in “${part}”`);
    let lo;
    let hi;
    if (range === '*') { lo = min; hi = max; } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      lo = value(a, field, min); hi = value(b, field, min);
    } else {
      lo = value(range, field, min); hi = stepText == null ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`“${part}” is out of range (${min}–${max})`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** `{ minute, hour, dom, month, dow }` as Sets, plus which day fields were left open. */
function parse(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A schedule has five parts: minute hour day month weekday');
  const spec = {};
  FIELDS.forEach((f, i) => { spec[f[0]] = parseField(parts[i], f); });
  spec.anyDom = parts[2] === '*';
  spec.anyDow = parts[4] === '*';
  return spec;
}

function dayMatches(spec, d) {
  const dom = spec.dom.has(d.getDate());
  const dow = spec.dow.has(d.getDay());
  if (spec.anyDom && spec.anyDow) return true;
  if (spec.anyDom) return dow;
  if (spec.anyDow) return dom;
  return dom || dow;
}

/** The first time strictly after `from` that `expr` fires, or null within four years. */
function next(expr, from = new Date()) {
  const spec = parse(expr);
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = from.getTime() + 4 * 366 * 86400000;
  while (d.getTime() < limit) {
    if (!spec.month.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue; }
    if (!dayMatches(spec, d)) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!spec.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!spec.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    return d;
  }
  return null;
}

/** The last time at or before `at` that `expr` fired — for noticing a run missed while closed. */
function previous(expr, at = new Date(), since) {
  let t = since ? new Date(since) : new Date(at.getTime() - 8 * 86400000);
  let last = null;
  for (let guard = 0; guard < 20000; guard += 1) {
    const n = next(expr, t);
    if (!n || n > at) break;
    last = n;
    t = n;
  }
  return last;
}

const pad = (n) => String(n).padStart(2, '0');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A schedule in words, for the common shapes; the expression itself otherwise. */
function describe(expr) {
  const [m, h, dom, mon, dow] = String(expr).trim().split(/\s+/);
  const at = /^\d+$/.test(m) && /^\d+$/.test(h) ? `at ${pad(h)}:${pad(m)}` : null;
  if (/^\*\/(\d+)$/.test(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${m.slice(2)} minutes`;
  if (/^\d+$/.test(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return m === '0' ? 'Every hour' : `Every hour at :${pad(m)}`;
  if (at && dom === '*' && mon === '*' && dow === '*') return `Every day ${at}`;
  if (at && dom === '*' && mon === '*' && dow === '1-5') return `Weekdays ${at}`;
  if (at && dom === '*' && mon === '*' && /^[0-6]$/.test(dow)) return `Every ${DAYS[dow]} ${at}`;
  if (at && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `On day ${dom} of every month ${at}`;
  return `Cron: ${expr}`;
}

module.exports = { parse, next, previous, describe };
