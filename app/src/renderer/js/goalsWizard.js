/*
 * A new plan, two ways — or a curriculum (courseWizard.js), a course written with AI.
 *
 * By hand: a name, and the first few branches if they come to mind — the map takes it from there.
 * With AI: say what you want to achieve, give it material (notes from the vault, or files — text,
 * PDF, Word), choose a time frame, and it drafts the branches and goals with dates. Problem sets
 * are offered where the material can be practised with questions, and never for goals that
 * questions cannot test.
 *
 * With no provider set up the AI way says why and where to set one up; the bundled models only
 * check and search text, and cannot write a plan.
 */

import { el, gicon, iconButton, field, toggle, motion, plainError } from './goalsKit.js';
import { groundingNotice, uncheckedReport } from './goalsGrounding.js';
import { materialPicker } from './goalsMaterialPicker.js';
import { courseForm } from './courseWizard.js';
import { newGoal } from './goalsModel.js';
import { goalsDrafts } from './goalsDrafts.js';

const HORIZONS = [[14, 'Two weeks'], [30, 'A month'], [90, 'Three months'], [180, 'Six months'], [365, 'A year']];
const EXAMPLES = ['Pass my organic chemistry final in May', 'Run a half marathon by spring', 'Learn enough Spanish for a month in Madrid'];

export function goalsWizard(host, { api, getFiles, ai, onCreated, onCourse, onCancel, pushEscape, openSettings, plannerOnly = false, modes = ['manual', 'ai', 'course'] }) {
  const root = el('section', 'gw');
  root.hidden = true;
  host.appendChild(root);
  let release = null;
  let busy = false;

  function open(mode = modes[0]) {
    root.hidden = false;
    release?.();
    release = pushEscape(() => { if (!busy) close(); });
    draw(mode);
    motion(root.firstChild, [{ opacity: 0, transform: 'translateY(16px) scale(0.985)' }, { opacity: 1, transform: 'none' }], { duration: 340 });
  }
  function close() {
    release?.(); release = null;
    root.hidden = true;
    root.replaceChildren();
    onCancel?.();
  }

  function draw(mode) {
    const curriculum = mode === 'course' || mode === 'dynamic';
    const card = el('div', curriculum ? 'gw-card cw-card' : 'gw-card');
    const head = el('div', 'gw-head');
    head.appendChild(el('h2', 'gw-title', curriculum ? 'Curriculum builder' : 'A new plan'));
    const x = iconButton('close', 'Close', 'g-btn');
    x.addEventListener('click', () => { if (!busy) close(); });
    head.appendChild(x);
    const tabs = el('div', 'gw-tabs');
    tabs.setAttribute('role', 'tablist');
    // A course is Fixed — written once, studied without AI, ever — or Dynamic: written parts and parts AI teaches.
    const choices = curriculum ? [['course', 'Fixed', 'book'], ['dynamic', 'Dynamic', 'spark']]
      : [['manual', 'By hand', 'map'], ['ai', 'With AI', 'spark'], ['course', 'Curriculum', 'book']].filter(([value]) => modes.includes(value));
    for (const [value, label, iconName] of choices) {
      const t = el('button', `gw-tab${mode === value ? ' is-on' : ''}`);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(mode === value));
      if (!curriculum) t.append(gicon(iconName));
      t.append(el('span', null, label));
      t.addEventListener('click', () => { if (!busy && mode !== value) draw(value); });
      tabs.appendChild(t);
    }
    const form = mode === 'ai' ? aiForm() : curriculum
      ? courseForm({ api, getFiles, footer, mode: mode === 'dynamic' ? 'dynamic' : 'fixed', setBusy: (b) => { busy = b; }, openSettings: () => { close(); openSettings(); },
        done: (course) => { release?.(); release = null; root.hidden = true; root.replaceChildren(); onCourse?.(course); } })
      : manualForm();
    tabs.hidden = choices.length < 2;
    card.append(head, tabs, form);
    root.replaceChildren(card);
    card.querySelector('input, textarea')?.focus();
  }

  function manualForm() {
    const form = el('form', 'gw-form');
    const name = el('input', 'gw-input');
    name.placeholder = 'Get fit, finish the thesis, move to Leeds…';
    name.required = true;
    const branches = el('textarea', 'gw-input');
    branches.rows = 4;
    branches.placeholder = 'One per line — e.g.\nStrength\nRunning\nSleep';
    const points = toggle('Points and streaks', false);
    const error = el('p', 'gw-error');
    const go = el('button', 'g-primary', 'Create plan');
    go.type = 'submit';
    form.append(field('Name', name), field('First branches', branches, 'Optional. Branches are the broad strands of a plan; goals go inside them.'),
      points, error, footer(go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!name.value.trim()) return;
      const lines = branches.value.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 20);
      const children = lines.map((t) => newGoal(t, plannerOnly ? { kind: 'frame' } : {}));
      go.disabled = true;
      try {
        const plan = await api.goals.save({ title: name.value.trim(), mode: 'manual', points: points.input.checked, children });
        release?.(); release = null; root.hidden = true; root.replaceChildren();
        onCreated(plan, { select: children[0]?.id });
      } catch (err) { error.textContent = plainError(err); go.disabled = false; }
    });
    return form;
  }

  async function completed(result) {
    const plan = result.plan || result;
    const open = () => { release?.(); release = null; root.hidden = true; root.replaceChildren(); onCreated(plan, {}); };
    const missing = result.coverage?.missing_milestone_weeks || [];
    // The source check reads the goals against the material the plan was written from, so the goals
    // the sources do not ground are shown here rather than left to be discovered later. It costs
    // nothing on a plan with no material (branchPlanning.js skips it) and says nothing when quiet —
    // but a check that *failed to run* is `uncheckedReport`, not silence, or an engine failure would
    // read as a pass.
    const report = api.goals.sourceCheck
      ? await api.goals.sourceCheck(plan.id).catch((err) => uncheckedReport(err)) : null;
    const notice = groundingNotice(report);
    if (!missing.length && !notice.length) { open(); return; }
    const card = el('div', 'gw-card');
    card.append(el('h2', 'gw-title', 'Plan saved'));
    if (missing.length) card.append(el('p', 'gw-error', 'Requested milestones are missing in weeks: ' + missing.join(', ')));
    card.append(...notice);
    const button = el('button', 'g-primary', 'Open plan'); button.type = 'button'; button.onclick = open;
    card.append(el('p', 'g-hint', 'You can add milestones or repair a branch from the canvas.'), button); root.replaceChildren(card);
  }

  function aiForm() {
    const form = el('form', 'gw-form');
    const drafts = goalsDrafts({ api, isBusy: () => busy, setBusy: value => { busy = value; }, done: completed });
    form.append(drafts.root);
    const status = ai();
    if (!status.ok) {
      const note = el('div', 'gw-off');
      note.append(gicon('spark'), el('p', null, status.reason || 'Set up an AI provider to draft plans.'),
        el('p', 'g-hint', 'The models that come with Integra check and search text; they cannot write a plan. Any provider works, including one running on this computer.'));
      const set = el('button', 'g-primary', 'Open Settings → AI');
      set.type = 'button';
      set.addEventListener('click', () => { close(); openSettings(); });
      note.appendChild(set);
      form.appendChild(note);
      return form;
    }
    const request = el('textarea', 'gw-input');
    request.rows = 3;
    request.placeholder = EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)];
    const material = materialPicker({ api, getFiles });
    const { drop, chips } = material;

    const horizon = el('select', 'gw-select');
    for (const [days, label] of HORIZONS) { const o = el('option', null, label); o.value = days; o.selected = days === 90; horizon.appendChild(o); }
    const sets = toggle('Add problem sets where they fit', true);
    if (plannerOnly) { sets.hidden = true; sets.input.checked = false; }
    const mark = el('select', 'gw-select');
    for (const m of [50, 60, 70, 80, 90]) { const o = el('option', null, `Pass at ${m}%`); o.value = m; o.selected = m === 70; mark.appendChild(o); }
    // Two formats: written as you go (needs AI; can ask for written answers), or all written now,
    // multiple choice and numbers only, with a spare each for a retake — usable with no AI at all.
    const format = el('div', 'gw-format');
    format.setAttribute('role', 'radiogroup');
    const FORMATS = [
      ['online', 'Written as you go', 'Each set is written when you start it. Can include written answers, which the AI grades. Needs AI.'],
      ['offline', 'Ready offline', 'Every set is written now, with a spare for a retake. Multiple choice and numbers only, graded by Integra — no internet or AI needed later.'],
    ];
    let chosenFormat = 'online';
    for (const [value, label, hint] of FORMATS) {
      const b = el('button', `gw-format-opt${value === chosenFormat ? ' is-on' : ''}`);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(value === chosenFormat));
      b.dataset.format = value;
      b.append(el('strong', null, label), el('span', null, hint));
      b.addEventListener('click', () => {
        chosenFormat = value;
        for (const o of format.children) { o.classList.toggle('is-on', o === b); o.setAttribute('aria-checked', String(o === b)); }
      });
      format.appendChild(b);
    }
    sets.input.addEventListener('change', () => { mark.disabled = !sets.input.checked; format.hidden = !sets.input.checked; });
    const points = toggle('Points and streaks', true);
    if (plannerOnly) { points.hidden = true; points.input.checked = false; format.hidden = true; }
    const staged = toggle('Save progress between stages', false);
    const row = el('div', 'gw-row');
    row.append(field('Time frame', horizon), field('Problem sets', mark));
    if (plannerOnly) row.lastChild.hidden = true;
    const progress = el('div', 'gw-progress');
    progress.hidden = true;
    const error = el('p', 'gw-error');
    const go = el('button', 'g-primary', 'Draft the plan');
    go.type = 'submit';
    form.append(field('What do you want to achieve?', request), field('Material', drop, 'Optional. The plan is grounded in what you give it.'),
      chips, row, sets, format, points, staged, progress, error, footer(go, `with ${status.model}`));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!request.value.trim()) { request.focus(); return; }
      if (material.reading()) { error.textContent = 'Still reading a file — a moment.'; return; }
      busy = true;
      go.disabled = true;
      error.textContent = '';
      progress.hidden = false;
      progress.replaceChildren(el('span', 'gw-shimmer'), el('span', 'gw-progress-text', 'Starting…'));
      const off = api.goals.onProgress((text) => { const t = progress.querySelector('.gw-progress-text'); if (t) t.textContent = text; });
      try {
        const result = await (staged.input.checked ? api.goals.draft : api.goals.plan)({
          request: request.value.trim(), horizon: Number(horizon.value), problemSets: sets.input.checked, offline: chosenFormat === 'offline',
          passMark: Number(mark.value), points: points.input.checked,
          ...(plannerOnly ? { plannerOnly: true } : {}),
          sources: material.sources(),
        });
        await completed(result);
      } catch (err) {
        error.textContent = plainError(err);
        progress.hidden = true;
        go.disabled = false;
        await drafts.refresh();
      } finally { off(); busy = false; }
    });
    return form;
  }

  function footer(go, note) {
    const row = el('div', 'gw-foot');
    if (note) row.appendChild(el('span', 'g-hint', note));
    row.appendChild(el('span', 'g-spacer'));
    const cancel = el('button', 'g-link', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { if (!busy) close(); });
    row.append(cancel, go);
    return row;
  }

  return { open, close, get isOpen() { return !root.hidden; } };
}
