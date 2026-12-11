/*
 * How a spreadsheet shows a number: Excel's General, and the number-format codes a cell carries
 * (`0.00`, `#,##0`, `0%`, `$#,##0.00`, `m/d/yyyy`, `h:mm AM/PM`…), in English. Enough of the
 * code language for what workbooks actually use; anything it does not follow falls back to General
 * rather than to a wrong number.
 */

const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);

/** Excel's 1900 date serials, including its 29 February 1900, so serials agree with Excel's. */
export const serialOf = (y, m, d) => { const s = (Date.UTC(y, m - 1, d) - EPOCH) / DAY; return s < 61 ? s - 1 : s; };
export function dateOf(serial) {
  const s = Math.floor(serial);
  if (s === 60) return { y: 1900, m: 2, d: 29 };
  const t = new Date(EPOCH + (s < 60 ? s + 1 : s) * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** A number as General shows it: about ten significant digits, exponent form when very large or small. */
export function general(n) {
  if (!Number.isFinite(n)) return '#NUM!';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e11 || abs < 1e-9) {
    const [m, e] = n.toExponential(5).split('e');
    return `${String(Number(m))}E${Number(e) < 0 ? '-' : '+'}${String(Math.abs(Number(e))).padStart(2, '0')}`;
  }
  return String(Number(n.toPrecision(10)));
}

/** The format codes Excel numbers instead of writing out (ECMA-376 §18.8.30, the en-US ones). */
export const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The code's sections without colours, conditions, escapes and quotes — what is left to read. */
function strip(section) {
  return section.replace(/\[[^\]]*\]/g, (m) => (/^\[h+\]|\[m+\]|\[s+\]$/i.test(m) ? m : '')).replace(/"[^"]*"|\\./g, '').replace(/_.|\*./g, '');
}
export const isDateCode = (code) => /[ymdhs]/i.test(strip(String(code).split(';')[0])) && !/^General$/i.test(code);

function formatDate(serial, code) {
  const { y, m, d } = dateOf(serial);
  let secs = Math.round((serial - Math.floor(serial)) * 86400);
  const ampm = /AM\/PM|A\/P/i.test(code);
  let h = Math.floor(secs / 3600); secs -= h * 3600;
  const mi = Math.floor(secs / 60), s = secs - mi * 60;
  const half = ampm ? (h % 12 || 12) : h;
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const pad = (n, w) => String(n).padStart(w, '0');
  // `m` after an `h` or before an `s` is minutes; elsewhere it is the month.
  const tokens = code.match(/"[^"]*"|\\.|\[h+\]|AM\/PM|A\/P|y+|m+|d+|h+|s+|[^"\\ymdhsAa[]+|./gi) || [];
  return tokens.map((t, i) => {
    const lower = t.toLowerCase();
    if (t.startsWith('"')) return t.slice(1, -1);
    if (t.startsWith('\\')) return t.slice(1);
    if (/^\[h+\]$/i.test(t)) return String(Math.floor(serial * 24));
    if (/^am\/pm$/i.test(t)) return h < 12 ? 'AM' : 'PM';
    if (/^a\/p$/i.test(t)) return h < 12 ? 'A' : 'P';
    if (lower[0] === 'y') return lower.length <= 2 ? pad(y % 100, 2) : String(y);
    if (lower[0] === 'd') return lower.length === 1 ? String(d) : lower.length === 2 ? pad(d, 2) : lower.length === 3 ? DAYS[wd].slice(0, 3) : DAYS[wd];
    if (lower[0] === 'h') return lower.length > 1 ? pad(half, 2) : String(half);
    if (lower[0] === 's') return lower.length > 1 ? pad(s, 2) : String(s);
    if (lower[0] === 'm') {
      const before = tokens.slice(0, i).reverse().find((x) => /^[a-z]/i.test(x) && !/^(am\/pm|a\/p)$/i.test(x));
      const after = tokens.slice(i + 1).find((x) => /^[a-z]/i.test(x) && !/^(am\/pm|a\/p)$/i.test(x));
      if (lower.length <= 2 && (/^h/i.test(before || '') || /^s/i.test(after || ''))) return lower.length === 2 ? pad(mi, 2) : String(mi);
      return lower.length === 1 ? String(m) : lower.length === 2 ? pad(m, 2) : lower.length === 3 ? MONTHS[m - 1].slice(0, 3) : lower.length === 5 ? MONTHS[m - 1][0] : MONTHS[m - 1];
    }
    return t;
  }).join('');
}

function formatPlain(n, section) {
  // Literal text before and after the digits, with quotes and escapes resolved.
  const literal = (s) => s.replace(/"([^"]*)"|\\(.)|_.|\*./g, (_, q, e) => q ?? e ?? '').replace(/\[[^\]]*\]/g, '');
  const m = /^(.*?)([#0?,.]*[#0?](?:[#0?,.]*)?(?:E[+-][0#]+)?)(.*)$/is.exec(section);
  if (!m) return literal(section);
  const [, pre, body, post] = m;
  const percent = (pre + post).replace(/"[^"]*"/g, '').includes('%');
  let value = Math.abs(percent ? n * 100 : n);
  const exp = /E[+-]([0#]+)/i.exec(body);
  const [intPart, frac = ''] = body.replace(/E[+-][0#]+/i, '').split('.');
  const places = (frac.match(/[0#?]/g) || []).length;
  const scaled = (intPart.match(/,+$/) || [''])[0].length; // trailing commas divide by 1000 each
  value /= 1000 ** scaled;
  let out;
  if (exp) {
    const [mant, e] = value.toExponential(places).split('e');
    out = `${mant}E${Number(e) < 0 ? '-' : '+'}${String(Math.abs(Number(e))).padStart(exp[1].length, '0')}`;
  } else {
    out = value.toFixed(places);
    const minFrac = (frac.match(/0/g) || []).length;
    if (places > minFrac) out = out.replace(new RegExp(`0{1,${places - minFrac}}$`), '').replace(/\.$/, '');
    let [i, f] = out.split('.');
    if (/,/.test(intPart.replace(/,+$/, ''))) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const minInt = (intPart.match(/0/g) || []).length;
    if (i === '0' && !minInt) i = '';
    else i = i.padStart(minInt, '0');
    out = f !== undefined ? `${i}.${f}` : i;
  }
  return literal(pre) + out + literal(post);
}

/** `n` written by the format code `code`. */
export function formatNumber(n, code) {
  if (!code || /^General$/i.test(code)) return general(n);
  const sections = String(code).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  let section = sections[0], value = n;
  if (n < 0 && sections.length > 1) { section = sections[1]; value = -n; }
  else if (n === 0 && sections.length > 2) section = sections[2];
  if (/^General$/i.test(section.replace(/\[[^\]]*\]/g, ''))) return (n < 0 && value > 0 ? '-' : '') + general(value);
  if (section === '@') return general(n);
  try {
    if (isDateCode(section)) return value < 0 ? '#'.repeat(8) : formatDate(value, section);
    if (/\//.test(section.replace(/"[^"]*"/g, ''))) return general(n); // fractions: shown as decimals
    const out = formatPlain(value, section);
    return value < 0 && sections.length === 1 ? `-${out}` : out;
  } catch { return general(n); }
}

/** The quick formats offered in the sheet's bar, as codes. */
export const QUICK = [
  ['General', 'General'], ['Number', '#,##0.00'], ['Whole number', '#,##0'], ['Percent', '0%'], ['Percent, 2 places', '0.00%'],
  ['Currency', '$#,##0.00'], ['Date', 'm/d/yyyy'], ['Long date', 'mmmm d, yyyy'], ['Time', 'h:mm AM/PM'], ['Text', '@'],
];
