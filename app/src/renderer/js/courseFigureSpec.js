/*
 * A course figure as data. A figure is never code or markup: it names one of the drawings Integra
 * knows (KINDS), the sliders a learner can move, the values derived from them by formula
 * (courseFormula.js), and which of those values move which part of the drawing. Integra draws it
 * (courseFigures.js), so a course file from anyone can be opened safely and every figure in every
 * course is drawn the same way.
 *
 * `figureSpec` checks and normalises one; it throws a sentence naming the field at fault, which is
 * also what a model writing a course is sent back to fix.
 */

import { compile, isName, MAX_FORMULA } from './courseFormula.js';
import { FIGURE_KINDS, KINDS } from './courseFigureKinds.js';

export { KINDS };
const TONES = ['accent', 'gold', 'ink'];

export const str = (value, limit, where, { required = false } = {}) => {
  if (value == null || value === '') { if (required) throw new Error(`${where} is missing`); return ''; }
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${where} must be text`);
  const text = String(value).trim();
  if (required && !text) throw new Error(`${where} is missing`);
  if (text.length > limit) throw new Error(`${where} is longer than ${limit} characters`);
  return text;
};
export const num = (value, where, { min = -1e9, max = 1e9 } = {}) => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`${where} must be a number from ${min} to ${max}`);
  return n;
};
export const list = (value, where, lo, hi) => {
  if (value == null && lo === 0) return [];
  if (!Array.isArray(value) || value.length < lo || value.length > hi) throw new Error(`${where} must list ${lo === hi ? lo : `${lo} to ${hi}`} item${hi === 1 ? '' : 's'}`);
  return value;
};

/** A slider: a named value the learner sets, within a range, in steps. */
function input(raw, where) {
  if (!raw || typeof raw !== 'object') throw new Error(`${where} must be an object`);
  const name = raw.name;
  if (!isName(name)) throw new Error(`${where}.name must be a short name of letters, digits and _`);
  const min = num(raw.min, `${where}.min`), max = num(raw.max, `${where}.max`);
  if (max <= min) throw new Error(`${where}.max must be above its min`);
  const step = raw.step == null ? (max - min) / 100 : num(raw.step, `${where}.step`, { min: 1e-9, max: max - min });
  if ((max - min) / step > 10000) throw new Error(`${where}.step is too fine for its range`);
  const value = num(raw.value ?? min, `${where}.value`, { min, max });
  return { name, label: str(raw.label, 40, `${where}.label`) || name, min, max, step, value, unit: str(raw.unit, 24, `${where}.unit`) };
}

/**
 * One figure, checked. Every formula is compiled against the names declared before it, so a typo
 * in a course is caught when the course is opened, never as a blank drawing in front of a class.
 */
export function figureSpec(raw, where = 'figure') {
  if (!raw || typeof raw !== 'object') throw new Error(`${where} must be an object`);
  if (!KINDS.includes(raw.kind)) throw new Error(`${where}.kind must be one of ${KINDS.join(', ')}`);
  const inputs = list(raw.inputs, `${where}.inputs`, 0, 3).map((x, i) => input(x, `${where}.inputs[${i}]`));
  const names = inputs.map((x) => x.name);
  const reserved = raw.kind === 'plot' ? ['x'] : [];
  if (new Set(names).size !== names.length || names.some((n) => reserved.includes(n))) throw new Error(`${where}.inputs repeat a name or use x`);
  const derived = list(raw.derived, `${where}.derived`, 0, 12).map((d, i) => {
    const at = `${where}.derived[${i}]`;
    if (!isName(d?.name) || names.includes(d.name) || reserved.includes(d.name)) throw new Error(`${at}.name must be a new short name`);
    const compiled = compile(d.formula, names);
    names.push(d.name);
    return { name: d.name, formula: String(d.formula), compiled };
  });
  // A binding: a formula over the figure's values (and `x`, on a plot's curves).
  const formula = (value, at, extra = []) => {
    if (value == null) throw new Error(`${at} is missing`);
    const text = typeof value === 'number' ? value : str(value, MAX_FORMULA, at, { required: true });
    return { formula: String(text), compiled: compile(text, [...names, ...extra]) };
  };
  const readouts = list(raw.readouts, `${where}.readouts`, 0, 3).map((r, i) => {
    const at = `${where}.readouts[${i}]`;
    if (!names.includes(r?.value)) throw new Error(`${at}.value must name one of the figure's values`);
    return { label: str(r.label, 24, `${at}.label`, { required: true }), value: r.value, unit: str(r.unit, 24, `${at}.unit`),
      digits: r.digits == null ? 2 : num(r.digits, `${at}.digits`, { min: 0, max: 4 }) };
  });
  // What the figure stands for: one of its kind's uses (courseFigureKinds.js), so a drawing is never
  // borrowed for an idea its mechanism does not model. Required of written courses (courseWriter.js).
  const uses = FIGURE_KINDS[raw.kind].uses;
  if (raw.use != null && !uses.includes(raw.use)) throw new Error(`${where}.use must be one of ${uses.map((u) => `“${u}”`).join(', ')} for a ${raw.kind}; if none of these is the idea, leave the figure out`);
  const base = { kind: raw.kind, ...(raw.use ? { use: raw.use } : {}), title: str(raw.title, 48, `${where}.title`), caption: str(raw.caption, 300, `${where}.caption`), inputs, derived, readouts };
  const label = (value, at) => str(value, 18, at);

  if (raw.kind === 'balance') {
    return { ...base, left: formula(raw.left, `${where}.left`), right: formula(raw.right, `${where}.right`),
      leftArm: raw.leftArm == null ? null : formula(raw.leftArm, `${where}.leftArm`),
      rightArm: raw.rightArm == null ? null : formula(raw.rightArm, `${where}.rightArm`),
      unit: str(raw.unit, 24, `${where}.unit`),
      leftLabel: label(raw.leftLabel, `${where}.leftLabel`), rightLabel: label(raw.rightLabel, `${where}.rightLabel`) };
  }
  if (raw.kind === 'tank') {
    return { ...base, level: formula(raw.level, `${where}.level`), capacity: num(raw.capacity, `${where}.capacity`, { min: 1e-6 }),
      inflow: raw.inflow == null ? null : formula(raw.inflow, `${where}.inflow`),
      outflow: raw.outflow == null ? null : formula(raw.outflow, `${where}.outflow`),
      label: label(raw.label, `${where}.label`) };
  }
  if (raw.kind === 'plot') {
    const axis = (a, at) => {
      if (!a || typeof a !== 'object') throw new Error(`${at} must be an object`);
      const min = num(a.min, `${at}.min`), max = num(a.max, `${at}.max`);
      if (max <= min) throw new Error(`${at}.max must be above its min`);
      return { min, max, label: str(a.label, 24, `${at}.label`) };
    };
    return { ...base, x: axis(raw.x, `${where}.x`), y: axis(raw.y, `${where}.y`),
      curves: list(raw.curves, `${where}.curves`, 1, 3).map((c, i) => ({
        ...formula(c?.formula, `${where}.curves[${i}].formula`, ['x']),
        label: label(c.label, `${where}.curves[${i}].label`), tone: TONES.includes(c.tone) ? c.tone : TONES[i] })),
      marker: raw.marker == null ? null : formula(raw.marker, `${where}.marker`) };
  }
  const optional = (value, at) => (value == null ? null : formula(value, at));
  // An axis may run either way: “millions of years ago” counts down.
  const span = (either = false) => {
    const from = num(raw.from, `${where}.from`), to = num(raw.to, `${where}.to`);
    if (either ? to === from : to <= from) throw new Error(`${where}.to must be ${either ? 'different from' : 'after'} its from`);
    return { from, to, unit: str(raw.unit, 24, `${where}.unit`) };
  };
  if (raw.kind === 'timeline') {
    const { from, to, unit } = span(true);
    return { ...base, from, to, unit,
      events: list(raw.events, `${where}.events`, 1, 12).map((e, i) => ({
        at: num(e?.at, `${where}.events[${i}].at`, { min: Math.min(from, to), max: Math.max(from, to) }), label: label(e.label, `${where}.events[${i}].label`) || `#${i + 1}` })),
      cursor: optional(raw.cursor, `${where}.cursor`) };
  }
  if (raw.kind === 'cycle') {
    return { ...base, unit: str(raw.unit, 16, `${where}.unit`),
      stations: list(raw.stations, `${where}.stations`, 3, 8).map((st, i) => ({
        label: label(st?.label, `${where}.stations[${i}].label`) || `#${i + 1}`, amount: optional(st?.amount, `${where}.stations[${i}].amount`) })),
      marker: optional(raw.marker, `${where}.marker`) };
  }
  if (raw.kind === 'tree') {
    const { from, to, unit } = span(true);
    const dir = Math.sign(to - from), lo = Math.min(from, to), hi = Math.max(from, to);
    const keys = new Set();
    const nodes = list(raw.nodes, `${where}.nodes`, 2, 24).map((n, i) => {
      const at = `${where}.nodes[${i}]`;
      const key = str(n?.key, 24, `${at}.key`, { required: true });
      if (keys.has(key)) throw new Error(`${at}.key “${key}” is used twice`);
      keys.add(key);
      const start = num(n.at, `${at}.at`, { min: lo, max: hi });
      const end = n.end == null ? null : num(n.end, `${at}.end`, { min: lo, max: hi });
      if (end != null && (end - start) * dir < 0) throw new Error(`${at}.end comes before its start`);
      return { key, label: label(n.label, `${at}.label`), parent: n.parent == null ? null : String(n.parent), at: start, end };
    });
    const roots = nodes.filter((n) => n.parent === null);
    if (roots.length !== 1) throw new Error(`${where}.nodes must have exactly one root (parent null)`);
    for (const n of nodes) {
      if (n.parent === null) continue;
      const parent = nodes.find((m) => m.key === n.parent);
      if (!parent) throw new Error(`${where}: node “${n.key}” names a parent “${n.parent}” that is not in the tree`);
      if ((n.at - parent.at) * dir < 0 || (parent.end != null && (n.at - parent.end) * dir > 0)) throw new Error(`${where}: node “${n.key}” splits at ${n.at}, outside its parent's span`);
    }
    return { ...base, from, to, unit, nodes, cursor: optional(raw.cursor, `${where}.cursor`) };
  }
  // strata
  return { ...base, unit: str(raw.unit, 16, `${where}.unit`),
    layers: list(raw.layers, `${where}.layers`, 2, 10).map((l, i) => ({
      label: label(l?.label, `${where}.layers[${i}].label`) || `#${i + 1}`, thickness: formula(l?.thickness, `${where}.layers[${i}].thickness`),
      tone: ['light', 'mid', 'dark'].includes(l.tone) ? l.tone : ['light', 'mid', 'dark'][i % 3] })),
    marker: optional(raw.marker, `${where}.marker`) };
}

/** A figure as stored and shared, in the shape `figureSpec` reads: a lone binding back to its formula. */
export function figureJson(spec) {
  return JSON.parse(JSON.stringify(spec, (key, value) => {
    if (key === 'compiled') return undefined;
    if (value && typeof value === 'object' && 'compiled' in value && Object.keys(value).length === 2) return value.formula;
    return value;
  }));
}
