/*
 * Reminders in the assistant panel (activity.js), beside Up next: what to be reminded of, and when.
 * Each becomes a system notification at its time (reminders.js in main). The form at the top sets
 * one by hand — a line of text, a date and time; the assistant sets them
 * too (its set_reminder tool), and those are marked as its own. Below: what is coming up, soonest
 * first, then what has already been shown. In a shared vault the form also asks who it is for:
 * just you, or everyone in the vault — whose Macs each show it at its time.
 */

import { el, icon } from './explorerItems.js';
import { plainError as clean } from './dom.js';

const MINUTE = 60000;
const pad = (n) => String(n).padStart(2, '0');
/** A Date as a datetime-local input's value, in local time. */
export const inputValue = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "today 17:30", "tomorrow 09:00", "Mon 28 Sep, 08:00". */
export function when(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(n)) / 86400000);
  const t = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `today ${t}`;
  if (diff === 1) return `tomorrow ${t}`;
  if (diff === -1) return `yesterday ${t}`;
  const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short',
    ...(d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {}) });
  return `${date}, ${t}`;
}

/** "in 5 min", "in 3 hours", "in 4 days" — how far off, for what is coming up. */
export function until(ms, now = Date.now()) {
  const left = ms - now;
  if (left < MINUTE) return 'in under a minute';
  if (left < 90 * MINUTE) return `in ${Math.round(left / MINUTE)} min`;
  if (left < 36 * 60 * MINUTE) return `in ${Math.round(left / (60 * MINUTE))} hours`;
  return `in ${Math.round(left / (1440 * MINUTE))} days`;
}

/** Quick times: an hour from now, this evening (if it is still before), tomorrow morning. */
export function quickTimes(now = new Date()) {
  const at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const hour = new Date(now.getTime() + 60 * MINUTE); hour.setSeconds(0, 0);
  const out = [['In 1 hour', hour]];
  if (now.getHours() < 17) out.push(['This evening', at(0, 18)]);
  out.push(['Tomorrow morning', at(1, 9)]);
  return out;
}

export function remindersView({ api }) {
  const root = el('div', 'rm');
  const list = el('div', 'rm-list');

  // --- the form -------------------------------------------------------------------------------
  const form = el('form', 'rm-form');
  form.noValidate = true; // a time that has passed is refused in Integra's words, not the browser's
  const text = el('input', 'rm-text');
  text.placeholder = 'Remind me to…';
  text.setAttribute('aria-label', 'What to be reminded of');
  text.maxLength = 500;
  const time = el('input', 'rm-time');
  time.type = 'datetime-local';
  time.setAttribute('aria-label', 'When');
  const add = el('button', 'rm-add', 'Add');
  add.type = 'submit';
  const error = el('div', 'rm-error');
  error.setAttribute('role', 'alert');
  // Who it is for: shown only when the open vault is shared.
  const who = el('select', 'rm-who');
  who.setAttribute('aria-label', 'Who to remind');
  who.hidden = true;
  const row = el('div', 'rm-row');
  row.append(time, who, add);
  form.append(text, row, error);

  function setQuick() {
    const now = new Date();
    time.min = inputValue(now);
    if (!time.value) time.value = inputValue(quickTimes(now)[0][1]);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const at = time.value ? new Date(time.value).getTime() : NaN;
    try {
      await api.reminders.add(text.value, at, !who.hidden && who.value === 'everyone');
      text.value = '';
      time.value = '';
      setQuick();
      refresh();
    } catch (err) { error.textContent = clean(err.message); }
  });

  // --- the list -------------------------------------------------------------------------------
  function item(r, now) {
    const node = el('div', `rm-item${r.fired ? ' is-shown' : ''}`);
    const body = el('div', 'rm-body');
    body.append(el('div', 'rm-what', r.text));
    const meta = el('div', 'rm-meta');
    meta.append(el('span', null, r.fired ? when(r.at, now) : `${when(r.at, now)} · ${until(r.at, now)}`));
    if (r.source === 'assistant') meta.append(el('span', 'rm-by', 'Set by the assistant'));
    if (r.shared) meta.append(el('span', 'rm-by', `Everyone in ${r.shared.name}${r.by ? ` · set by ${r.by}` : ''}`));
    body.append(meta);
    const remove = el('button', 'rm-remove');
    remove.type = 'button';
    remove.title = r.shared ? (r.fired ? 'Remove for everyone' : 'Cancel for everyone') : r.fired ? 'Remove' : 'Cancel this reminder';
    remove.setAttribute('aria-label', remove.title);
    remove.append(icon('close'));
    remove.addEventListener('click', async () => { await api.reminders.remove(r.id); refresh(); });
    node.append(body, remove);
    return node;
  }

  async function sharedChoice() {
    const vault = await api.reminders.sharedVault?.().catch(() => null);
    const keep = who.value;
    who.hidden = !vault;
    if (!vault) return;
    who.replaceChildren(...[['me', 'Just me'], ['everyone', `Everyone in ${vault.name}`]].map(([value, label]) => {
      const o = el('option', null, label); o.value = value; return o;
    }));
    who.value = keep || 'me';
  }

  async function refresh() {
    sharedChoice();
    const all = await api.reminders.list();
    const now = Date.now();
    const upcoming = all.filter((r) => !r.fired), shown = all.filter((r) => r.fired);
    const parts = [];
    if (!all.length) {
      const empty = el('div', 'hx-empty rm-empty');
      empty.append(el('p', null, 'No reminders'));
      parts.push(empty);
    }
    if (upcoming.length) parts.push(el('div', 'hx-day', 'Coming up'), ...upcoming.map((r) => item(r, now)));
    if (shown.length) {
      const head = el('div', 'hx-day rm-earlier');
      const clear = el('button', 'hx-action', 'Clear');
      clear.type = 'button';
      clear.addEventListener('click', async () => { await api.reminders.clearShown(); refresh(); });
      head.append(el('span', null, 'Earlier'), clear);
      parts.push(head, ...shown.map((r) => item(r, now)));
    }
    list.replaceChildren(...parts);
  }

  root.append(form, list);
  setQuick();
  // "in 5 min" stays true while the page is open; the earliest time moves with the clock.
  const tick = setInterval(() => { setQuick(); refresh(); }, 30000);
  const off = api.reminders.onChanged(refresh);
  return { el: root, refresh, destroy: () => { clearInterval(tick); off(); } };
}
