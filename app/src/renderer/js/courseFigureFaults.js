/*
 * Whether a checked figure (courseFigureSpec.js) draws as intended. The writer's checks
 * (courseWriter.js) send these sentences back to the model to fix.
 */

/**
 * What a checked figure would get wrong on screen, in sentences a writer can fix: values with no
 * number at the starting settings, weights beyond the pans, a tank that overflows, curves that leave
 * the board, a marker off the scale. Empty when the figure draws as intended.
 */
export function figureFaults(spec, where = 'figure') {
  const faults = [];
  const at = (set = {}) => {
    const v = {};
    for (const x of spec.inputs) v[x.name] = set[x.name] ?? x.value;
    for (const d of spec.derived) v[d.name] = d.compiled.at(v);
    return v;
  };
  const start = at();
  for (const d of spec.derived) if (!Number.isFinite(start[d.name])) faults.push(`${where}: “${d.name}” gives no number at the starting slider values`);
  for (const r of spec.readouts) if (!Number.isFinite(start[r.value])) faults.push(`${where}: the readout “${r.label}” shows no number at the starting values`);
  // The starting settings and every corner of the sliders' ranges.
  const corners = [{}];
  for (const x of spec.inputs) corners.splice(0, corners.length, ...corners.flatMap((c) => [{ ...c, [x.name]: x.min }, { ...c, [x.name]: x.max }]));
  const each = (fn) => [start, ...corners.map(at)].map(fn);
  if (spec.kind === 'balance') {
    for (const side of ['left', 'right']) {
      const w = spec[side].compiled.at(start);
      if (!(w >= 0 && w <= 12)) faults.push(`${where}.${side} is ${w} at the starting values; a pan shows 0–12 weights, so scale it into that range`);
      const arm = spec[`${side}Arm`];
      if (arm && each((v) => arm.compiled.at(v)).some((n) => !(n >= 1 && n <= 6))) faults.push(`${where}.${side}Arm must stay within notches 1–6 for every slider setting`);
    }
  }
  if (spec.kind === 'tank') {
    const level = spec.level.compiled.at(start);
    if (!(level >= 0 && level <= spec.capacity)) faults.push(`${where}.level is ${level} at the starting values, outside 0–${spec.capacity}`);
    if (each((v) => spec.level.compiled.at(v)).every((n) => n === level)) faults.push(`${where}.level never changes when the sliders move`);
  }
  if (spec.kind === 'plot') {
    spec.curves.forEach((c, i) => {
      let inside = 0;
      for (let k = 0; k <= 60; k++) {
        const y = c.compiled.at({ ...start, x: spec.x.min + (k / 60) * (spec.x.max - spec.x.min) });
        if (y >= spec.y.min && y <= spec.y.max) inside += 1;
      }
      if (inside < 15) faults.push(`${where}.curves[${i}] is mostly off the board at the starting values; widen y or rescale the curve`);
    });
    const m = spec.marker?.compiled.at(start);
    if (spec.marker && !(m >= spec.x.min && m <= spec.x.max)) faults.push(`${where}.marker is ${m}, outside the x range`);
  }
  if (spec.kind === 'timeline' && spec.cursor) {
    const c = spec.cursor.compiled.at(start);
    if (!(c >= Math.min(spec.from, spec.to) && c <= Math.max(spec.from, spec.to))) faults.push(`${where}.cursor is ${c}, outside ${spec.from}–${spec.to}`);
  }
  if (spec.kind === 'cycle') {
    spec.stations.forEach((st, i) => { if (st.amount && !(st.amount.compiled.at(start) >= 0)) faults.push(`${where}.stations[${i}].amount must be 0 or more at the starting values`); });
    const m = spec.marker?.compiled.at(start);
    if (spec.marker && !(m >= 0 && m <= spec.stations.length)) faults.push(`${where}.marker is ${m}; it counts stations from 0 to ${spec.stations.length}`);
  }
  if (spec.kind === 'tree' && spec.cursor) {
    const c = spec.cursor.compiled.at(start);
    if (!(c >= Math.min(spec.from, spec.to) && c <= Math.max(spec.from, spec.to))) faults.push(`${where}.cursor is ${c}, outside ${spec.from}–${spec.to}`);
  }
  if (spec.kind === 'strata') {
    const total = spec.layers.reduce((n, l) => n + l.thickness.compiled.at(start), 0);
    spec.layers.forEach((l, i) => { if (!(l.thickness.compiled.at(start) > 0)) faults.push(`${where}.layers[${i}].thickness must be above 0 at the starting values`); });
    const m = spec.marker?.compiled.at(start);
    if (spec.marker && !(m >= 0 && m <= total)) faults.push(`${where}.marker is ${m}, outside the column's 0–${total}`);
  }
  return faults;
}
