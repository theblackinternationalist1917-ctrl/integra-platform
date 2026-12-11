/* Small, portable inputs for subject-specific libraries. No library options or executable code. */
import { str, num, list } from './courseFigureSpec.js';
import { compile } from './courseFormula.js';
export const SPECIALIST_KINDS = ['geometry', 'function', 'molecule', 'music'];
export function specialistSpec(raw, base, where) {
  const text = (value, max, field) => str(value, max, `${where}.${field}`, { required: true });
  const number = (value, field) => num(value, `${where}.${field}`, { min: -10000, max: 10000 });
  if (raw.kind === 'function') {
    const expression = text(raw.expression, 300, 'expression'); compile(expression, ['x']);
    const domain = list(raw.domain, `${where}.domain`, 2, 2).map((n, i) => number(n, `domain[${i}]`));
    if (domain[0] >= domain[1]) throw new Error(`${where}.domain must increase`);
    return { ...base, library: 'jsxgraph', expression, domain };
  }
  if (raw.kind === 'geometry') {
    const points = list(raw.points, `${where}.points`, 2, 12).map(p => ({
      id: text(p?.id, 24, 'point.id'), label: text(p?.label, 24, 'point.label'),
      x: number(p?.x, 'point.x'), y: number(p?.y, 'point.y') }));
    const ids = new Map(points.map(p => [p.id, p]));
    if (ids.size !== points.length || points.some(p => /[<>]/.test(p.label))) throw new Error(`${where}.points need unique ids and plain labels`);
    const pair = (a, b) => { if (!ids.has(a) || !ids.has(b) || a === b || ids.get(a).x === ids.get(b).x && ids.get(a).y === ids.get(b).y)
      throw new Error(`${where} needs two different, noncoincident points`); };
    const segments = list(raw.segments || [], `${where}.segments`, 0, 18).map(e => { pair(e?.from, e?.to); return { from: e.from, to: e.to }; });
    const circles = list(raw.circles || [], `${where}.circles`, 0, 6).map(c => { pair(c?.center, c?.through); return { center: c.center, through: c.through }; });
    if (!segments.length && !circles.length) throw new Error(`${where} needs a segment or circle`);
    return { ...base, library: 'jsxgraph', points, segments, circles };
  }
  if (raw.kind === 'molecule') {
    const smiles = text(raw.smiles, 300, 'smiles');
    if (smiles.includes('://') || !/^[A-Za-z0-9@+\-\[\]()\\/%=#$.:]+$/.test(smiles) || (smiles.match(/[A-Z]|[bcnops]/g) || []).length > 80)
      throw new Error(`${where}.smiles must be a small SMILES structure, not a reaction, URL or script`);
    return { ...base, library: 'smiles-drawer', smiles };
  }
  const key = text(raw.key, 3, 'key'), meter = text(raw.meter, 5, 'meter'), length = text(raw.length, 4, 'length');
  const notes = text(raw.notes, 500, 'notes');
  if (!/^[A-G](?:#|b)?m?$/.test(key) || !/^(?:[1-9]|1[0-6])\/(?:1|2|4|8|16)$/.test(meter) || !['1/2', '1/4', '1/8', '1/16'].includes(length)
    || !/^[A-Ga-gzZxX0-9_\^=,/'\s|:[\](){}\-.<>]+$/.test(notes) || (notes.match(/\|/g) || []).length > 16 || !/[A-Ga-g]/.test(notes))
    throw new Error(`${where}.music needs a supported key, meter, length and short ABC notes without headers or directives`);
  return { ...base, library: 'abcjs', key, meter, length, notes };
}
export const musicAbc = spec => `X:1\nM:${spec.meter}\nL:${spec.length}\nK:${spec.key}\n${spec.notes}`;
