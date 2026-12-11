/*
 * A course figure on the page: the drawing in a plate (figure number top left, title top right,
 * clear controls, live readouts and a literal diagram of its quantities), the
 * sliders under it, and the caption below.
 *
 * Moving a slider sets new values from the figure's formulas at once (the readout is exact); the
 * drawing follows them with a short eased glide, and holds still when motion is reduced.
 */

import { el } from './goalsKit.js';
import { calm } from './goalsKit.js';
import { figureSpec } from './courseFigureSpec.js';
import { evaluate, shown } from './courseFormula.js';
import { balance, tank, plot, timeline, cycle, tree, strata } from './courseFlatFigures.js';

const DRAW = { balance, tank, plot, timeline, cycle, tree, strata };

/**
 * `raw`: a figure as stored. `at`: slider values to start from. `hide`: values whose readout is
 * withheld (the one a question asks for). `locked`: no sliders — a figure shown at fixed settings.
 */
export function figureCard(raw, { number = 1, at = {}, hide = [], locked = false, task = '', onChange } = {}) {
  const spec = figureSpec(raw);
  const set = {};
  for (const x of spec.inputs) set[x.name] = Number.isFinite(at[x.name]) ? at[x.name] : x.value;
  const art = DRAW[spec.kind](spec);
  const root = el('figure', 'cf');
  const plate = el('div', 'cf-plate');
  const corner = (name, text) => { const c = el('span', `cf-corner is-${name}`, text); plate.appendChild(c); return c; };
  corner('fig', `Fig ${number}`);
  if (spec.title) corner('title', spec.title);
  corner('hint', locked || !spec.inputs.length ? 'Read the figure' : task ? 'Your move' : 'Move the sliders');
  const readout = corner('readout', '');
  readout.setAttribute('aria-live', 'polite');
  const stage = el('div', 'cf-stage');
  stage.appendChild(art.svg);
  plate.appendChild(stage);
  root.appendChild(plate);

  const controls = el('div', 'cf-controls');
  const outputs = {};
  if (!locked) {
    for (const x of spec.inputs) {
      const row = el('label', 'cf-slider');
      const name = el('span', 'cf-slider-name', x.label);
      const range = el('input', 'cf-range');
      Object.assign(range, { type: 'range', min: x.min, max: x.max, step: x.step, value: set[x.name] });
      range.setAttribute('aria-label', x.label);
      const out = el('output', 'cf-slider-value');
      outputs[x.name] = out;
      range.addEventListener('input', () => { set[x.name] = Number(range.value); changed(); });
      row.append(name, range, out);
      controls.appendChild(row);
    }
  }
  if (controls.children.length) root.appendChild(controls);
  if (spec.caption) root.appendChild(el('figcaption', 'cf-caption', spec.caption));

  // --- values, readout and the glide ----------------------------------------------------------
  let target = evaluate(spec.inputs, spec.derived, set);
  let now = { ...target };
  let frame = 0;
  let last = 0;
  const unitOf = (name) => spec.inputs.find((x) => x.name === name)?.unit || '';

  function words() {
    for (const x of spec.inputs) if (outputs[x.name]) outputs[x.name].textContent = `${shown(set[x.name], 3)}${x.unit ? ` ${x.unit}` : ''}`;
    readout.textContent = spec.readouts.filter((r) => !hide.includes(r.value))
      .map((r) => `${r.label} ${shown(target[r.value], r.digits)}${r.unit || unitOf(r.value) ? ` ${r.unit || unitOf(r.value)}` : ''}`).join(' · ');
  }
  function step(t) {
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 1 / 60;
    last = t;
    let moving = false;
    for (const key of Object.keys(target)) {
      const a = now[key], b = target[key];
      if (!Number.isFinite(b) || !Number.isFinite(a)) { now[key] = b; continue; }
      const next = a + (b - a) * (1 - Math.exp(-dt / 0.12));
      now[key] = Math.abs(b - next) < Math.abs(b) * 1e-4 + 1e-6 ? b : next;
      if (now[key] !== b) moving = true;
    }
    art.update(now,target);
    frame = moving ? requestAnimationFrame(step) : 0;
  }
  function changed() {
    target = evaluate(spec.inputs, spec.derived, set);
    words();
    onChange?.({ ...set });
    if (calm()) { now = { ...target }; art.update(now); return; }
    if (!frame) { last = 0; frame = requestAnimationFrame(step); }
  }
  words();
  art.update(now);

  return {
    el: root,
    /** The slider values as they are now: what a “set” question is answered with. */
    values: () => ({ ...set }),
    stop: () => { cancelAnimationFrame(frame); frame = 0; },
  };
}
