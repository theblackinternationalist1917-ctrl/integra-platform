/*
 * Spreadsheet formulas: read into tokens and a tree, and written back with their references moved.
 *
 * The grammar is Excel's, the part people use: numbers, "text", TRUE/FALSE, #errors, cell and
 * range references (`B2`, `$B$2`, `A1:C9`, `A:A`, `3:3`, `Sheet2!A1`, `'My sheet'!A1:B2`),
 * function calls, and the operators `+ - * / ^ & % = <> < > <= >=`. Precedence follows Excel:
 * a leading minus binds tighter than `^`, so `-2^2` is 4.
 *
 * References are moved on the tokens, not the tree, so a formula keeps the spacing and case it
 * was typed with: copying `=SUM( a1:a3 )` down one row gives `=SUM( a2:a4 )`.
 */

export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;

/** 0 → A, 26 → AA. */
export function colName(c) {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
/** A → 0, AA → 26. */
export function colIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}
/** `B3` → { r: 2, c: 1 }, or null. */
export function parseAddress(text) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(text).trim());
  if (!m) return null;
  const r = Number(m[2]) - 1, c = colIndex(m[1]);
  return r >= 0 && r < MAX_ROWS && c < MAX_COLS ? { r, c } : null;
}
export const address = (r, c) => `${colName(c)}${r + 1}`;

/** A sheet's name as a formula writes it: quoted when it has to be. */
export const sheetPrefix = (name) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !parseAddress(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`);

export const ERRORS = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#SPILL!', '#CALC!', '#GETTING_DATA'];

// One reference: an optional sheet, then a cell, a column span or a row span (each end may be `$`-fixed).
const SHEET = String.raw`(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!`;
const CELL = String.raw`(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})`;
const REF = new RegExp(String.raw`^(?:${SHEET})?(?:${CELL}(?::${CELL})?|(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})|(\$?)(\d{1,7}):(\$?)(\d{1,7}))(?![A-Za-z0-9_(])`);
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const OPS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '%', '(', ')', ',', ';', ':'];

/** The parts of a reference token, with 0-based indices; `whole` is 'col' or 'row' for `A:A` / `3:3`. */
function refOf(m) {
  const sheet = m[1] != null ? m[1].replace(/''/g, "'") : m[2] ?? null;
  if (m[4]) {
    const a = { r: Number(m[6]) - 1, c: colIndex(m[4]), ar: Boolean(m[5]), ac: Boolean(m[3]) };
    if (!m[8]) return { sheet, ...a };
    const b = { r: Number(m[10]) - 1, c: colIndex(m[8]), ar: Boolean(m[9]), ac: Boolean(m[7]) };
    return { sheet, a, b };
  }
  if (m[12]) return { sheet, whole: 'col', a: { r: 0, c: colIndex(m[12]), ar: true, ac: Boolean(m[11]) }, b: { r: MAX_ROWS - 1, c: colIndex(m[14]), ar: true, ac: Boolean(m[13]) } };
  return { sheet, whole: 'row', a: { r: Number(m[16]) - 1, c: 0, ar: Boolean(m[15]), ac: true }, b: { r: Number(m[18]) - 1, c: MAX_COLS - 1, ar: Boolean(m[17]), ac: true } };
}

/** Tokens with their place in the text: `{ type, text, start, end, value?, ref? }`. Throws on what it cannot read. */
export function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const ws = /^\s+/.exec(rest);
    if (ws) { i += ws[0].length; continue; }
    const push = (type, text, extra = {}) => { out.push({ type, text, start: i, end: i + text.length, ...extra }); i += text.length; };
    if (rest[0] === '"') {
      const m = /^"((?:[^"]|"")*)"/.exec(rest);
      if (!m) throw new SyntaxError('A text in quotes is not closed');
      push('str', m[0], { value: m[1].replace(/""/g, '"') });
      continue;
    }
    if (rest[0] === '#') {
      const e = ERRORS.find((x) => rest.toUpperCase().startsWith(x));
      if (!e) throw new SyntaxError(`Unknown error value ${rest.split(/[\s,)]/)[0]}`);
      push('err', rest.slice(0, e.length), { value: e });
      continue;
    }
    const ref = REF.exec(rest);
    if (ref && !(ref[12] == null && ref[16] == null && ref[4] == null)) { push('ref', ref[0], { ref: refOf(ref) }); continue; }
    const num = NUMBER.exec(rest);
    if (num) { push('num', num[0], { value: Number(num[0]) }); continue; }
    const word = /^(?:'(?:[^']|'')+'|[A-Za-z_\\][A-Za-z0-9_.\\]*)(!)?/.exec(rest);
    if (word && !word[1]) {
      const after = src.slice(i + word[0].length).trimStart();
      if (after[0] === '(') { push('fn', word[0], { value: word[0].toUpperCase().replace(/^_XLFN\./, '') }); continue; }
      const upper = word[0].toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') { push('bool', word[0], { value: upper === 'TRUE' }); continue; }
      push('name', word[0], { value: word[0] });
      continue;
    }
    const op = OPS.find((o) => rest.startsWith(o));
    if (op) { push('op', op); continue; }
    throw new SyntaxError(`Unexpected "${rest[0]}"`);
  }
  return out;
}

const BINARY = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };

/** The formula's tree. `src` is the formula without its leading `=`. */
export function parse(src) {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (t, op) => t && t.type === 'op' && t.text === op;
  const expect = (op) => {
    if (!isOp(peek(), op)) throw new SyntaxError(peek() ? `Expected "${op}" before "${peek().text}"` : `Expected "${op}"`);
    pos += 1;
  };

  function binary(min) {
    let left = unary();
    for (;;) {
      const t = peek();
      const prec = t && t.type === 'op' ? BINARY[t.text] : undefined;
      if (prec === undefined || prec < min) return left;
      pos += 1;
      // `^` is left-associative in Excel (2^3^2 = 64), like the rest.
      left = { t: 'bin', op: t.text, a: left, b: binary(prec + 1) };
    }
  }
  function unary() {
    const t = peek();
    if (isOp(t, '-') || isOp(t, '+')) { pos += 1; const a = unary(); return t.text === '-' ? { t: 'neg', a } : a; }
    return postfix(primary());
  }
  function postfix(node) {
    while (isOp(peek(), '%')) { pos += 1; node = { t: 'pct', a: node }; }
    return node;
  }
  function primary() {
    const t = peek();
    if (!t) throw new SyntaxError('The formula ends too soon');
    pos += 1;
    if (t.type === 'num') return { t: 'num', v: t.value };
    if (t.type === 'str') return { t: 'str', v: t.value };
    if (t.type === 'bool') return { t: 'bool', v: t.value };
    if (t.type === 'err') return { t: 'err', v: t.value };
    if (t.type === 'ref') return t.ref.a ? { t: 'range', ...t.ref } : { t: 'ref', ...t.ref };
    if (t.type === 'name') return { t: 'name', v: t.value };
    if (t.type === 'fn') {
      expect('(');
      const args = [];
      if (!isOp(peek(), ')')) {
        for (;;) {
          // An empty argument, as in `IF(A1,,2)`, is a blank.
          args.push(isOp(peek(), ',') || isOp(peek(), ')') ? { t: 'blank' } : binary(1));
          if (isOp(peek(), ',') || isOp(peek(), ';')) { pos += 1; continue; }
          break;
        }
      }
      expect(')');
      return { t: 'fn', name: t.value, args };
    }
    if (isOp(t, '(')) { const inner = binary(1); expect(')'); return inner; }
    throw new SyntaxError(`Unexpected "${t.text}"`);
  }

  const tree = binary(1);
  if (pos < tokens.length) throw new SyntaxError(`Unexpected "${tokens[pos].text}"`);
  return tree;
}

// --- moving references ---------------------------------------------------------------------------

function writeEnd(p, whole) {
  if (whole === 'col') return `${p.ac ? '$' : ''}${colName(p.c)}`;
  if (whole === 'row') return `${p.ar ? '$' : ''}${p.r + 1}`;
  return `${p.ac ? '$' : ''}${colName(p.c)}${p.ar ? '$' : ''}${p.r + 1}`;
}
/** A reference as text, keeping the sheet prefix it was written with. */
function writeRef(text, ref) {
  const bang = text.lastIndexOf('!');
  const prefix = bang >= 0 ? text.slice(0, bang + 1) : '';
  const a = ref.a || ref;
  return prefix + writeEnd(a, ref.whole) + (ref.a ? `:${writeEnd(ref.b, ref.whole)}` : '');
}

/** Every reference token rewritten by `fn(ref)` → a new ref, or null for `#REF!`. Other text is kept as typed. */
export function mapRefs(src, fn) {
  let tokens;
  try { tokens = tokenize(src); } catch { return src; }
  let out = '', at = 0;
  for (const t of tokens) {
    if (t.type !== 'ref') continue;
    const next = fn(t.ref);
    out += src.slice(at, t.start) + (next ? writeRef(t.text, next) : '#REF!');
    at = t.end;
  }
  return out + src.slice(at);
}

const inBounds = (p) => p.r >= 0 && p.c >= 0 && p.r < MAX_ROWS && p.c < MAX_COLS;

/** The formula copied `dr` rows and `dc` columns away: relative parts move, `$` parts stay. */
export function shift(src, dr, dc) {
  const move = (p, whole) => ({
    ...p,
    r: p.ar || whole === 'col' ? p.r : p.r + dr,
    c: p.ac || whole === 'row' ? p.c : p.c + dc,
  });
  return mapRefs(src, (ref) => {
    if (!ref.a) { const p = move(ref); return inBounds(p) ? { ...ref, ...p } : null; }
    const a = move(ref.a, ref.whole), b = move(ref.b, ref.whole);
    return inBounds(a) && inBounds(b) ? { ...ref, a, b } : null;
  });
}

/**
 * The formula after `count` rows (axis 'r') or columns (axis 'c') were inserted at `at` on the sheet
 * `sheet` (a negative count deletes them). `home` is the sheet the formula is on, for references
 * without a sheet prefix. A reference to a deleted cell becomes `#REF!`; a range loses the deleted part.
 */
export function restructure(src, { sheet, home, axis, at, count }) {
  return mapRefs(src, (ref) => {
    if ((ref.sheet ?? home).toLowerCase() !== sheet.toLowerCase()) return ref;
    const one = (p) => {
      const v = p[axis];
      if (v < at) return p;
      if (count < 0 && v < at - count) return null;
      return { ...p, [axis]: v + count };
    };
    if (!ref.a) { const p = one(ref); return p ? { ...ref, ...p } : null; }
    if (ref.whole === (axis === 'r' ? 'col' : 'row')) return ref;
    let lo = ref.a[axis], hi = ref.b[axis];
    if (count > 0) {
      if (lo >= at) lo += count;
      if (hi >= at) hi += count;
    } else {
      const end = at - count; // deleted: [at, end)
      const map = (v, edge) => (v < at ? v : v >= end ? v + count : edge);
      lo = map(lo, at);
      hi = map(hi, at - 1);
      if (hi < lo) return null;
    }
    return { ...ref, a: { ...ref.a, [axis]: lo }, b: { ...ref.b, [axis]: hi } };
  });
}

/** The formula with references to sheet `from` naming `to` instead (`to` null: those references become #REF!). */
export function renameSheet(src, from, to) {
  let tokens;
  try { tokens = tokenize(src); } catch { return src; }
  let out = '', at = 0;
  for (const t of tokens) {
    if (t.type !== 'ref' || t.ref.sheet == null || t.ref.sheet.toLowerCase() !== from.toLowerCase()) continue;
    out += src.slice(at, t.start) + (to == null ? '#REF!' : sheetPrefix(to) + t.text.slice(t.text.lastIndexOf('!') + 1));
    at = t.end;
  }
  return out + src.slice(at);
}

/** Function names used in a formula, upper-cased (for the "can Integra work this out" check). */
export function functionsIn(src) {
  try { return tokenize(src).filter((t) => t.type === 'fn').map((t) => t.value); } catch { return []; }
}
