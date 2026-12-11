/*
 * The one calculation behind a course figure: a small arithmetic language, parsed here and never
 * handed to `eval`. A figure's sliders, the picture they move, its readout and the answer key of a
 * question asked about it all come from these formulas, so what the figure shows and what is
 * marked right cannot disagree.
 *
 *   numbers, names of the figure's values, + - * / ^, parentheses, and the functions in FUNCTIONS.
 *
 * A course file comes from someone else, so a formula is hostile input: it is length-capped,
 * depth-capped, may only name values the figure declares, and evaluates to a finite number or to
 * nothing (NaN), never to an error thrown into the page.
 */

const FUNCTIONS = {
  abs: [1, Math.abs], sqrt: [1, Math.sqrt], exp: [1, Math.exp], ln: [1, Math.log], log10: [1, Math.log10],
  sin: [1, Math.sin], cos: [1, Math.cos], tan: [1, Math.tan], atan: [1, Math.atan],
  floor: [1, Math.floor], ceil: [1, Math.ceil], round: [1, Math.round],
  min: [2, Math.min], max: [2, Math.max], pow: [2, Math.pow],
  clamp: [3, (x, lo, hi) => Math.min(hi, Math.max(lo, x))],
};
const CONSTANTS = { pi: Math.PI, e: Math.E };
export const MAX_FORMULA = 300;
const MAX_DEPTH = 40;
const NAME = /^[a-z][a-z0-9_]{0,23}$/i;

function tokens(text) {
  const out = [];
  const re = /\s*(?:(\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)|([a-z_][a-z0-9_]*)|(\S))/giy;
  let m;
  let at = 0;
  while (text.slice(at).trim() && (m = re.exec(text))) {
    at = re.lastIndex;
    if (m[1] !== undefined) out.push({ num: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ name: m[2] });
    else if ('+-*/^(),'.includes(m[3])) out.push({ op: m[3] });
    else throw new Error(`“${m[3]}” cannot appear in a formula`);
  }
  if (text.slice(at).trim()) throw new Error('The formula could not be read');
  return out;
}

/**
 * A formula as a function of named values, and the names it uses. Throws with a plain sentence
 * when the text is not a formula or names something not in `allowed`.
 */
export function compile(text, allowed = []) {
  if (typeof text === 'number' && Number.isFinite(text)) return { names: [], at: () => text };
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_FORMULA) throw new Error('A formula must be 1–300 characters');
  const list = tokens(text);
  const known = new Set(allowed);
  const names = new Set();
  let i = 0;
  let depth = 0;
  const peek = (op) => list[i]?.op === op;
  const take = (op) => { if (!peek(op)) throw new Error(`Expected “${op}” in the formula`); i += 1; };
  const deeper = (fn) => { if (++depth > MAX_DEPTH) throw new Error('The formula is nested too deeply'); const r = fn(); depth -= 1; return r; };

  const expr = () => deeper(() => {
    let left = term();
    while (peek('+') || peek('-')) {
      const op = list[i++].op, a = left, b = term();
      left = op === '+' ? (v) => a(v) + b(v) : (v) => a(v) - b(v);
    }
    return left;
  });
  const term = () => {
    let left = unary();
    while (peek('*') || peek('/')) {
      const op = list[i++].op, a = left, b = unary();
      left = op === '*' ? (v) => a(v) * b(v) : (v) => a(v) / b(v);
    }
    return left;
  };
  const unary = () => deeper(() => {
    if (peek('-')) { i += 1; const a = unary(); return (v) => -a(v); }
    if (peek('+')) { i += 1; return unary(); }
    return power();
  });
  const power = () => {
    const base = atom();
    if (!peek('^')) return base;
    i += 1;
    const exponent = unary();
    return (v) => base(v) ** exponent(v);
  };
  const atom = () => {
    const t = list[i++];
    if (!t) throw new Error('The formula ends too soon');
    if (t.num !== undefined) return () => t.num;
    if (t.op === '(') { const inner = expr(); take(')'); return inner; }
    if (t.name !== undefined) {
      const key = t.name.toLowerCase();
      if (peek('(')) {
        const fn = Object.hasOwn(FUNCTIONS, key) ? FUNCTIONS[key] : null;
        if (!fn) throw new Error(`${t.name} is not a function a formula can use`);
        i += 1;
        const args = [expr()];
        while (peek(',')) { i += 1; args.push(expr()); }
        take(')');
        if (args.length !== fn[0]) throw new Error(`${key} takes ${fn[0]} value${fn[0] === 1 ? '' : 's'}`);
        return (v) => fn[1](...args.map((a) => a(v)));
      }
      if (known.has(t.name)) { names.add(t.name); return (v) => v[t.name]; }
      if (Object.hasOwn(CONSTANTS, key)) return () => CONSTANTS[key];
      throw new Error(`The formula names “${t.name}”, which this figure does not have`);
    }
    throw new Error(`“${t.op}” is out of place in the formula`);
  };

  const fn = expr();
  if (i < list.length) throw new Error(`“${list[i].op ?? list[i].name ?? list[i].num}” is out of place in the formula`);
  return {
    names: [...names],
    at: (values) => { const n = fn(values); return Number.isFinite(n) ? n : NaN; },
  };
}

export const isName = (value) => typeof value === 'string' && NAME.test(value)
  && !Object.hasOwn(CONSTANTS, value.toLowerCase()) && !Object.hasOwn(FUNCTIONS, value.toLowerCase()) && !(value in Object.prototype);

/**
 * A figure's values from its inputs, then its derived values in order (each may use the ones
 * before it). `inputs`: [{ name, value }]; `derived`: [{ name, formula }]; `set`: overrides.
 */
export function evaluate(inputs, derived, set = {}) {
  const values = {};
  for (const input of inputs) values[input.name] = Number.isFinite(set[input.name]) ? set[input.name] : input.value;
  for (const d of derived) values[d.name] = d.compiled.at(values);
  return values;
}

/** A number as a person would read it off the figure: `digits` decimals, trailing zeros dropped. */
export function shown(n, digits = 2) {
  if (!Number.isFinite(n)) return '—';
  const fixed = n.toFixed(Math.max(0, Math.min(6, digits)));
  return (digits > 0 ? fixed.replace(/\.?0+$/, '') : fixed).replace(/^-0$/, '0');
}
