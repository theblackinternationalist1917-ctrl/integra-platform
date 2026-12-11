/*
 * Schedule: one page in the assistant panel (activity.js) for the two kinds of thing Integra does
 * at a set time, as two tabs under one header — Reminders (a line of text Integra shows you once,
 * remindersView.js) and Scheduled tasks (prompts the assistant runs on a repeat, tasksView.js).
 * The same tabs as the History page. The header's + starts whichever kind is showing; the two
 * views are used as they are, neither rewritten.
 */

import { el, icon } from './explorerItems.js';
import { remindersView } from './remindersView.js';
import { tasksView } from './tasksView.js';

export function scheduleView(deps) {
  const root = el('div', 'hx');
  const tabs = el('div', 'hx-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Schedule');
  const body = el('div');
  const make = { reminders: () => remindersView(deps), tasks: () => tasksView(deps) };
  let current = 'reminders';
  let view = make[current]();

  function show(id) {
    if (id === current) return;
    current = id;
    for (const tab of tabs.children) {
      const on = tab.dataset.tab === id;
      tab.classList.toggle('is-on', on);
      tab.setAttribute('aria-selected', String(on));
    }
    view.destroy?.();
    view = make[id]();
    body.replaceChildren(view.el);
    view.refresh();
  }
  for (const [id, label] of [['reminders', 'Reminders'], ['tasks', 'Scheduled tasks']]) {
    const tab = el('button', id === current ? 'is-on' : null, label);
    tab.type = 'button';
    tab.dataset.tab = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(id === current));
    tab.addEventListener('click', () => show(id));
    tabs.append(tab);
  }
  body.append(view.el);
  root.append(tabs, body);

  const plus = el('button', 'tk-new');
  plus.type = 'button';
  plus.title = 'New';
  plus.setAttribute('aria-label', 'New reminder or task');
  plus.append(icon('plus'));
  plus.addEventListener('click', () => {
    if (current === 'tasks') view.action.click();
    else view.el.querySelector('.rm-text')?.focus();
  });

  return { el: root, action: plus, refresh: () => view.refresh(), destroy: () => view.destroy?.() };
}
