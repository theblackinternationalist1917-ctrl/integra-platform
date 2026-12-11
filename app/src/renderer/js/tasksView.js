/*
 * Scheduled tasks in the assistant panel (scheduler.js runs them): a list of what runs when,
 * with a switch, Run now, Edit and Delete for each, and a form that turns plain choices —
 * "every weekday at 08:00" — into the cron schedule underneath, previewing the next three runs
 * as you choose. Custom cron is there for anything the choices do not cover.
 */

import { el, icon } from './explorerItems.js';
import { scheduledControls, showScheduledRuns } from './scheduledControls.js';
import { plainError as clean } from './dom.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATUS = { completed: 'Finished', incomplete: 'Stopped before finishing', cancelled: 'Cancelled', unavailable: 'Assistant unavailable' };
/** A run time as it matters: "Today 17:30", "Tomorrow 08:00", "Mon 28 Sep, 08:00". */
function when(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86400000);
  const t = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `today ${t}`;
  if (diff === 1) return `tomorrow ${t}`;
  if (diff === -1) return `yesterday ${t}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`;
}

/** A cron schedule from the form's plain choices. */
function fromChoices(kind, hhmm, weekday, monthday, custom) {
  const [h, m] = (hhmm || '08:00').split(':').map(Number);
  switch (kind) {
    case 'hour': return `${m || 0} * * * *`;
    case 'day': return `${m} ${h} * * *`;
    case 'weekdays': return `${m} ${h} * * 1-5`;
    case 'week': return `${m} ${h} * * ${weekday}`;
    case 'month': return `${m} ${h} ${monthday} * *`;
    default: return custom.trim();
  }
}
/** The form's choices from a schedule, where it is one of them; custom otherwise. */
function toChoices(schedule) {
  const [m, h, dom, mon, dow] = schedule.split(/\s+/);
  const time = /^\d+$/.test(h) && /^\d+$/.test(m) ? `${h.padStart(2, '0')}:${m.padStart(2, '0')}` : '08:00';
  if (/^\d+$/.test(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return { kind: 'hour', time: `00:${m.padStart(2, '0')}` };
  if (mon !== '*') return { kind: 'custom', time };
  if (dom === '*' && dow === '*') return { kind: 'day', time };
  if (dom === '*' && dow === '1-5') return { kind: 'weekdays', time };
  if (dom === '*' && /^[0-6]$/.test(dow)) return { kind: 'week', time, weekday: dow };
  if (/^\d+$/.test(dom) && dow === '*') return { kind: 'month', time, monthday: dom };
  return { kind: 'custom', time };
}

function field(label, control, hint) {
  const wrap = el('label', 'tk-field');
  wrap.append(el('span', 'tk-label', label), control);
  if (hint) wrap.append(el('small', 'tk-hint', hint));
  return wrap;
}

function ordinal(n) {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th';
  return `${n}${tail}`;
}

/** Vault folders as a menu; a saved folder that no longer exists stays chosen, and "New folder…" names one. */
function folderChoice(vault, initial) {
  const element = el('div', 'tk-folder');
  const menu = el('select'); menu.setAttribute('aria-label', 'Folder for saved answers');
  const name = el('input'); name.setAttribute('aria-label', 'New folder name'); name.placeholder = 'Folder name'; name.hidden = true;
  const render = (folders) => {
    menu.replaceChildren();
    const options = [['', 'Don’t save — keep answers in the chat'], ...folders.map(f => [f, f])];
    if (initial && !folders.includes(initial)) options.push([initial, `${initial} (created on first run)`]);
    options.push(['\u0000new', 'New folder…']);
    for (const [v, t] of options) { const o = el('option', null, t); o.value = v; menu.append(o); }
    menu.value = initial;
  };
  menu.addEventListener('change', () => { name.hidden = menu.value !== '\u0000new'; if (!name.hidden) name.focus(); });
  render([]);
  (async () => {
    const found = [];
    const walk = nodes => { for (const n of nodes || []) if (n.kind === 'dir') { found.push(n.path); walk(n.children); } };
    try { walk(await vault?.tree?.()); } catch { /* keep the saved choice */ }
    const keep = menu.value; render(found.sort((a, b) => a.localeCompare(b))); if (keep) menu.value = keep;
  })();
  element.append(menu, name);
  return { element, value: () => (menu.value === '\u0000new' ? name.value.trim() : menu.value) };
}

export function tasksView({ api, setStatus }) {
  const root = el('div', 'tk');
  const newBtn = el('button', 'tk-new');
  newBtn.type = 'button';
  newBtn.title = 'New task';
  newBtn.setAttribute('aria-label', 'New task');
  newBtn.append(icon('plus'));
  const formSlot = el('div');
  const list = el('div', 'tk-list');
  root.append(formSlot, list);

  function form(task = {}) {
    const box = el('form', 'tk-form');
    const name = el('input');
    name.value = task.name || '';
    name.placeholder = 'Morning digest';
    const prompt = el('textarea');
    prompt.rows = 4;
    prompt.value = task.prompt || '';
    prompt.placeholder = 'Summarise the notes I changed yesterday…';
    const choice = toChoices(task.schedule || '0 8 * * *');
    const kind = el('select');
    for (const [v, t] of [['hour', 'Every hour'], ['day', 'Every day'], ['weekdays', 'Every weekday'], ['week', 'Every week'], ['month', 'Every month'], ['custom', 'Custom (cron)']]) {
      const o = el('option', null, t); o.value = v; kind.append(o);
    }
    kind.value = choice.kind;
    const time = el('input'); time.type = 'time'; time.value = choice.time;
    const weekday = el('select');
    DAYS.forEach((d, i) => { const o = el('option', null, d); o.value = String(i); weekday.append(o); });
    weekday.value = choice.weekday || '1';
    const monthday = el('select');
    for (let d = 1; d <= 28; d += 1) { const o = el('option', null, ordinal(d)); o.value = String(d); monthday.append(o); }
    monthday.value = choice.monthday || '1';
    const custom = el('input'); custom.value = task.schedule || '0 8 * * *'; custom.placeholder = 'minute hour day month weekday'; custom.spellcheck = false;
    const when_ = el('div', 'tk-when');
    const preview = el('div', 'tk-preview');
    const folders = folderChoice(api.vault, task.saveTo || '');
    const saveTo = folders.element;
    const catchUp = el('input'); catchUp.type = 'checkbox'; catchUp.checked = task.catchUp !== false;
    const catchLabel = el('label', 'tk-check'); catchLabel.append(catchUp, el('span', null, 'If a run is missed while Integra is closed, run it once when it opens'));
    const controls = scheduledControls(task, field, api.vault);
    const error = el('div', 'tk-error');
    error.setAttribute('role', 'alert');
    const save = el('button', 'tk-primary', task.id ? 'Save changes' : 'Create task'); save.type = 'submit';
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    const buttons = el('div', 'tk-buttons'); buttons.append(cancel, save);
    when_.append(kind, time, weekday, monthday, custom);
    for (const [control, label] of [[kind, 'Repeat'], [time, 'Run time'], [weekday, 'Day of the week'], [monthday, 'Day of the month'], [custom, 'Custom cron schedule']]) control.setAttribute('aria-label', label);
    name.required = true; prompt.required = true; time.required = true;
    box.append(
      el('div', 'tk-form-title', task.id ? 'Edit task' : 'New scheduled task'),
      field('Name', name),
      field('What should the assistant do?', prompt, 'Runs as a question to the assistant. Any edit it proposes waits in the chat for your review.'),
      field('When', when_), preview,
      field('Also save each answer as a note', saveTo),
      catchLabel, controls.element, error, buttons,
    );
    const schedule = () => fromChoices(kind.value, time.value, weekday.value, monthday.value, custom.value);
    let ticket = 0;
    const sync = async () => {
      time.hidden = kind.value === 'custom';
      weekday.hidden = kind.value !== 'week';
      monthday.hidden = kind.value !== 'month';
      custom.hidden = kind.value !== 'custom';
      time.disabled = time.hidden; weekday.disabled = weekday.hidden; monthday.disabled = monthday.hidden; custom.disabled = custom.hidden;
      const mine = (ticket += 1);
      const p = await api.tasks.preview(schedule());
      if (mine !== ticket) return;
      preview.classList.toggle('is-bad', !p.ok);
      preview.textContent = p.ok ? `${p.describe} — next run ${when(p.next[0])}` : p.error;
    };
    for (const c of [kind, time, weekday, monthday, custom]) c.addEventListener('input', sync);
    sync();
    cancel.addEventListener('click', () => { formSlot.replaceChildren(); });
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      try {
        await api.tasks.save({ id: task.id, name: name.value, prompt: prompt.value, schedule: schedule(),
          enabled: task.enabled !== false, catchUp: catchUp.checked, saveTo: folders.value(), ...controls.value() });
        formSlot.replaceChildren();
        refresh();
      } catch (err) { error.textContent = clean(err.message); }
    });
    formSlot.replaceChildren(box);
    box.animate?.([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
    name.focus();
  }

  function card(t) {
    const item = el('div', `tk-item${t.enabled ? '' : ' is-paused'}${t.running ? ' is-running' : ''}`);
    const toggle = el('input', 'tk-switch');
    toggle.type = 'checkbox';
    toggle.checked = t.enabled;
    toggle.title = t.enabled ? 'On — click to pause' : 'Paused — click to turn on';
    toggle.addEventListener('change', () => api.tasks.enable(t.id, toggle.checked).then(refresh));
    const head = el('div', 'tk-head');
    const text = el('div', 'tk-text');
    text.append(el('div', 'tk-name', t.name), el('div', 'tk-schedule', t.describe));
    head.append(text, toggle);
    const facts = el('div', 'tk-facts');
    facts.append(el('span', null, t.running ? 'Running now…' : t.enabled ? `Next ${when(t.dueAt)}` : 'Paused'));
    if (t.lastRun) {
      const status = STATUS[t.lastStatus] || t.lastStatus || '';
      facts.append(el('span', `tk-last${/error|unavailable|timed/.test(t.lastStatus || '') ? ' is-bad' : ''}`, `Last ${when(t.lastRun)}${status ? ` · ${status}` : ''}`));
    }
    const prompt = el('div', 'tk-prompt', t.prompt);
    const acts = el('div', 'tk-actions');
    const act = (label, run, cls) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', run); return b; };
    acts.append(
      act('Run now', async () => {
        try { await api.tasks.run(t.id); } catch (e) { setStatus(clean(e.message)); }
        refresh();
      }),
      act('Edit', () => form(t)),
      act('Delete', () => {
        acts.replaceChildren(el('span', 'tk-confirm', `Delete “${t.name}”?`),
          act('Delete', () => api.tasks.remove(t.id).then(refresh), 'is-danger'), act('Keep', refresh));
      }),
    );
    const runs = el('div');
    if (t.resumable) acts.prepend(act(t.runStage === 'answered' ? 'Retry saving answer' : 'Resume last run', async () => {
      try { await api.tasks.resume(t.id); } catch (e) { setStatus(clean(e.message)); } refresh();
    }));
    if (t.dependencies?.length) acts.append(act('Refresh changed sources', async () => {
      try { await api.tasks.changed(t.id); } catch (e) { setStatus(clean(e.message)); } refresh();
    }));
    acts.append(act('Full refresh', async () => {
      try { await api.tasks.refresh(t.id); } catch (e) { setStatus(clean(e.message)); } refresh();
    }), act('Run history', () => showScheduledRuns(t, api, runs)));
    item.append(head, facts, prompt, acts, runs);
    if (t.saveTo) prompt.after(el('div', 'tk-saves', `Answers saved to ${t.saveTo}/`));
    return item;
  }

  async function refresh() {
    const tasks = await api.tasks.list();
    if (!tasks.length) {
      const empty = el('div', 'hx-empty');
      empty.append(el('p', null, 'No scheduled tasks'), el('small', null, 'Prompts the assistant runs on a schedule.'));
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...tasks.map(card));
  }
  newBtn.addEventListener('click', () => form());
  const off = api.tasks.onChanged(refresh);
  return { el: root, refresh, destroy: off, action: newBtn };
}
