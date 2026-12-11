/*
 * Plan: its topic, milestones, final goal and a deadline picked on a calendar.
 *
 * The three fields are the plan's own anatomy in the owner's words — topic, milestones, final goal
 * — each written in a white pill, with the question above it. The deadline is not one of four
 * words: it is a day, found on a month grid you can walk backwards and forwards and pick from.
 *
 * The calendar is the app's one sheet of paper: white, black ink, Monday first, a chosen day filled
 * black. Weeks move with its arrows and with PageUp/PageDown; days with the arrow keys; Enter picks.
 * "No deadline" switches the sheet off and says so, and nothing here but the topic is required.
 *
 * The message carries the three fields as its own lines and the day it closes on, and the engine is
 * asked to survey the vault first, ask only what the fields left open, and stop before drafting.
 */
import { chrome, run, commit, make, say, monthName } from './startChrome.js';

const pad = value => String(value).padStart(2, '0');
export const dayKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const fromKey = key => { const [year, month, day] = key.split('-').map(Number); return new Date(year, month - 1, day); };
export const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const lastOfMonth = date => new Date(date.getFullYear(), date.getMonth() + 1, 0);

/** The weeks of a month, Monday first: dates in the month, nulls for the blanks either side. */
export function monthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7;             // 0 for Monday
  const length = new Date(year, month + 1, 0).getDate();
  const cells = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= length; day++) cells.push(new Date(year, month, day));
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

const clean = text => String(text || '').trim().replace(/[.!?]+$/, '');

/** One milestone per line, as the field takes them; blanks dropped, and the list bounded. */
export function milestonesOf(text) {
  return String(text || '').split('\n').map(line => clean(line)).filter(Boolean).slice(0, 12);
}

export function planPrompt({ topic, goal, milestones, deadline } = {}) {
  const about = clean(topic);
  const done = clean(goal);
  const steps = milestonesOf(Array.isArray(milestones) ? milestones.join('\n') : milestones);
  const due = deadline instanceof Date ? deadline : deadline ? fromKey(String(deadline)) : null;
  const when = due ? `Due by ${say(due)}.` : 'No deadline.';
  // Only what the fields left open is asked for, and always two questions: the intake is an
  // exchange, not a form that swallows the plan whole.
  const open = [];
  if (!done) open.push('what the final goal is');
  if (!steps.length) open.push('the milestones you would set');
  if (!open.length) open.push('what would make it worth doing');
  if (open.length === 1) open.push('what is most likely to get in the way');
  return `Plan "${about}". ${when}`
    + `\n${steps.length ? `Milestones I have in mind:\n${steps.map(step => `- ${step}`).join('\n')}`
      : 'I have not set any milestones.'}`
    + `\n${done ? `Final goal: ${done}.` : 'I have not set a final goal.'}`
    + '\n\nBefore you draft anything, survey my vault: the plans I have saved, what is due, my reminders and the'
    + ' topics I keep returning to.'
    + `\n\nThen ask me the two questions that would still shape this plan — ${open[0]} and ${open[1]} — and`
    + ' anything the vault shows is already in the way. Ask, then stop: do not create the plan until I answer.';
}

/**
 * One answer: its question above, and the writing itself in a pill.
 *
 * Every field is the same thing at rest — one line in a pill — and grows to hold what is written in
 * it, so nothing is a different shape from its neighbours until it has something to say. `list`
 * marks the one where Enter means another line; in the others Enter is the form's own submit.
 */
function field({ id, label, placeholder, list = false }) {
  const wrap = make('div', 'plan-field');
  const input = make('textarea', 'plan-answer');
  input.id = id;
  input.rows = 1;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  input.setAttribute('maxlength', list ? '600' : '240');
  input.addEventListener('input', () => grow(input));
  const micro = make('label', 'plan-label', label);
  micro.htmlFor = id;
  const pill = make('div', 'plan-pill');
  pill.append(input);
  wrap.append(micro, pill);
  return { wrap, input };
}

/** The box is as tall as what it holds, so a fourth milestone is visible as it is typed. */
const grow = input => {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
};

export function planStart(ctx, actions) {
  const { root, heading } = chrome('Plan', 'Start a plan.', actions);
  const hint = make('p', 'start-hint');
  hint.textContent = 'It reads your notes, plans and reminders, asks before writing, and saves the plan to Goals.';
  root.append(hint);                                // said before anything is asked for

  const form = make('form', 'plan-form');
  form.noValidate = true;

  // In the order a plan is built, in the owner's words.
  // The examples name different kinds of project and the plain stages any of them passes through,
  // so an empty field reads as a shape to fill rather than as the one thing this surface expects.
  const topic = field({ id: 'plan-topic', label: 'Topic', placeholder: 'e.g. A book, a course, a move' });
  const steps = field({ id: 'plan-steps', label: 'Milestones', list: true,
    placeholder: 'One per line — gather, make, send' });
  const goal = field({ id: 'plan-goal', label: 'Final goal', placeholder: 'e.g. Finished and handed over' });
  const fields = make('div', 'plan-fields');
  fields.append(topic.wrap, steps.wrap, goal.wrap);

  const kicker = make('p', 'start-kicker plan-kicker', 'By when?');
  const sheet = make('div', 'plan-cal');
  const head = make('div', 'cal-head');
  const prev = make('button', 'cal-nav', '‹');
  prev.setAttribute('aria-label', 'Previous month');
  const month = make('p', 'cal-month');
  month.setAttribute('aria-live', 'polite');
  const next = make('button', 'cal-nav', '›');
  next.setAttribute('aria-label', 'Next month');
  head.append(prev, month, next);

  const week = make('div', 'cal-week');
  week.setAttribute('role', 'row');
  for (const name of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
    const cell = make('span', '', name.slice(0, 1));
    cell.setAttribute('role', 'columnheader');
    cell.setAttribute('aria-label', name);
    week.append(cell);
  }
  const grid = make('div', 'cal-grid');
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'Deadline');
  sheet.append(head, week, grid);

  // A switch with a mark, not a caption: with a day chosen, the words alone read as a status line.
  const none = make('button', 'plan-none');
  const noneMark = make('span', 'plan-none-mark');
  noneMark.setAttribute('aria-hidden', 'true');
  noneMark.append(make('i', ''));
  none.append(noneMark, make('span', '', 'No deadline'));
  none.setAttribute('aria-pressed', 'false');
  const note = make('p', 'plan-note');

  const today = new Date();
  let view = new Date(today.getFullYear(), today.getMonth(), 1);
  let chosen = lastOfMonth(today);          // the month you are in, through its end
  let remembered = chosen;
  const cells = new Map();

  const write = () => {
    note.textContent = chosen ? `Due by ${say(chosen)}.` : 'No deadline — the plan stays open.';
    sheet.classList.toggle('is-off', !chosen);
    sheet.inert = !chosen;
    none.setAttribute('aria-pressed', String(!chosen));
    none.classList.toggle('is-on', !chosen);
  };

  const roving = day => { for (const [key, cell] of cells) cell.tabIndex = key === day ? 0 : -1; };

  function render(focus) {
    month.textContent = `${monthName(view.getMonth())} ${view.getFullYear()}`;
    grid.replaceChildren();
    cells.clear();
    const here = chosen && chosen.getFullYear() === view.getFullYear() && chosen.getMonth() === view.getMonth();
    const tabbable = here ? dayKey(chosen) : dayKey(new Date(view.getFullYear(), view.getMonth(), 1));
    for (const dates of monthMatrix(view.getFullYear(), view.getMonth())) {
      const row = make('div', 'cal-row');
      row.setAttribute('role', 'row');
      for (const date of dates) {
        if (!date) {
          const gap = make('span', 'cal-space');
          gap.setAttribute('aria-hidden', 'true');
          row.append(gap);
          continue;
        }
        const cell = make('button', 'cal-day', String(date.getDate()));
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', `${say(date)} ${date.getFullYear()}`);
        cell.setAttribute('aria-selected', String(Boolean(chosen && dayKey(date) === dayKey(chosen))));
        cell.dataset.day = dayKey(date);
        cell.tabIndex = dayKey(date) === tabbable ? 0 : -1;
        if (dayKey(date) === dayKey(today)) cell.classList.add('is-today');
        if (chosen && dayKey(date) === dayKey(chosen)) cell.classList.add('is-on');
        cell.addEventListener('click', () => choose(date));
        cells.set(dayKey(date), cell);
        row.append(cell);
      }
      grid.append(row);
    }
    write();
    if (focus) cells.get(focus)?.focus();
  }

  function choose(date) {
    chosen = date;
    remembered = date;
    write();
    roving(dayKey(date));
    for (const [key, cell] of cells) {
      const on = key === dayKey(date);
      cell.classList.toggle('is-on', on);
      cell.setAttribute('aria-selected', String(on));
    }
  }

  /** Move the view to a date's month if it is elsewhere, then put focus on that day. */
  function walkTo(date) {
    if (date.getFullYear() !== view.getFullYear() || date.getMonth() !== view.getMonth()) {
      view = new Date(date.getFullYear(), date.getMonth(), 1);
      render(dayKey(date));
    } else {
      roving(dayKey(date));
      cells.get(dayKey(date))?.focus();
    }
  }

  prev.addEventListener('click', () => { view = new Date(view.getFullYear(), view.getMonth() - 1, 1); render(); });
  next.addEventListener('click', () => { view = new Date(view.getFullYear(), view.getMonth() + 1, 1); render(); });

  grid.addEventListener('keydown', event => {
    const day = event.target.dataset?.day;
    if (!day) return;
    const at = fromKey(day);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (step) { event.preventDefault(); walkTo(addDays(at, step)); return; }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      walkTo(new Date(at.getFullYear(), at.getMonth() + (event.key === 'PageDown' ? 1 : -1), at.getDate()));
      return;
    }
    if (event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const offset = (at.getDay() + 6) % 7;                 // steps back to Monday
    walkTo(addDays(at, event.key === 'Home' ? -offset : 6 - offset));
  });

  none.addEventListener('click', () => {
    if (chosen) {
      remembered = chosen;
      chosen = null;
      write();
      return;
    }
    chosen = remembered || lastOfMonth(new Date());
    view = new Date(chosen.getFullYear(), chosen.getMonth(), 1);
    render(dayKey(chosen));
  });

  render();

  const go = run('Draft plan');
  go.type = 'submit';                        // the form owns the submit: Enter and this button agree
  go.disabled = true;
  // Enter is the form's submit in the two one-line fields; in the list it is another milestone.
  for (const single of [topic.input, goal.input]) {
    single.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey) return;
      event.preventDefault();
      if (!go.disabled) go.click();
    });
  }
  topic.input.addEventListener('input', () => { go.disabled = !topic.input.value.trim(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!topic.input.value.trim()) { topic.input.focus(); return; }
    commit(go, planPrompt({
      topic: topic.input.value, goal: goal.input.value, milestones: steps.input.value, deadline: chosen,
    }), actions, `Plan · ${topic.input.value.trim()}`);
  });
  // The deadline is its own column when there is room for one; under the fields when there is not.
  const when = make('div', 'plan-when');
  when.append(kicker, sheet, none, note);
  form.append(fields, when, go);
  root.append(form);
  return {
    root, heading, go, input: topic.input,
    fields: { topic: topic.input, steps: steps.input, goal: goal.input },
  };
}
