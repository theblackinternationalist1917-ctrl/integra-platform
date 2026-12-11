import { calm } from './reveal.js';
/*
 * The assistant panel's other pages, behind the buttons in its header:
 *
 *   Reminders & tasks (scheduleView.js) reminders (remindersView.js: a line of text and a time,
 *                     notified once) and scheduled tasks (tasksView.js: prompts run on a repeat)
 *   Edits             (historyView.js)  what you changed, with versions to restore
 *   AI activity       (historyView.js)  what the assistant read, proposed and changed
 *
 * Up next (goalPath.js, from goalsSetup.js) joins them: the goal you are on and the ones after it;
 * and Learning (curriculumProgress.js): the course you are taking and how it is going.
 *
 * A narrow panel keeps every page within reach: the buttons that do not fit wait behind ⋯,
 * last first, rather than being clipped.
 *
 * A page takes the chat's place — in the side panel or in the expanded view alike — and the
 * same button, or Back, returns to the conversation, which is left exactly as it was.
 */

import { el, icon } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { scheduleView } from './scheduleView.js';
import { scheduleAttention } from './scheduleAttention.js';
import { historyView } from './historyView.js';

const EASE = 'cubic-bezier(0.22, 0.8, 0.2, 1)';

const PAGES = {
  schedule: { title: 'Schedule', make: (d) => scheduleView(d) },
  history: { title: 'Activity history', make: (d) => combinedHistory(d) },
};

/** The page a new session reopens: the one the last session left on screen, unless it belongs
 *  to a context that must be entered first — Community needs its network — in which case the
 *  conversation starts clean. An id whose page never registered (its module is gone) restores
 *  nothing rather than throwing at boot. */
export function pageToRestore(saved, registered) {
  return saved && saved !== 'community' && registered ? saved : null;
}

export function activity({ panel, api, assistant, getOpenPath, openNote, afterRestore, setStatus }) {
  const pages = { ...PAGES };
  const buttons = Object.fromEntries(Object.keys(PAGES).map((id) => [id, document.getElementById(`view-${id}`)]));
  const page = el('section', 'activity');
  page.hidden = true;
  const head = el('div', 'activity-head');
  const back = el('button', 'activity-back');
  back.type = 'button';
  back.title = 'Back to the chat';
  back.setAttribute('aria-label', 'Back to the chat');
  back.append(icon('back'));
  const title = el('div', 'activity-title');
  const slot = el('div', 'activity-action');
  head.append(back, title, slot);
  const body = el('div', 'activity-body');
  page.append(head, body);
  panel.querySelector('.panel-head').after(page);

  let current = null;
  let view = null;
  const deps = { api, assistant, getOpenPath, openNote, afterRestore, setStatus, closePage: () => close() };
  // Tool choice is shell memory, kept beside the module strip setting in prefs (localStorage
  // does not survive this app's restarts). Writes are fire-and-forget: losing one costs a
  // session's memory, and blocking a page switch on IPC would not.
  const saveChoice = (id) => { api.prefs?.set({ panelPage: id || null }).catch(() => {}); };

  function show(id) {
    // A page takes the panel's place exactly where the panel is, as it always has: expanding is
    // the owner's own move (⇧V), never a side effect of opening Reminders or AI activity.
    panel.dispatchEvent(new CustomEvent('assistant-page', { detail: { page: id } }));
    if (id === current) { close(); return; }
    view?.destroy?.();
    current = id;
    saveChoice(id); // the shell remembers the tool choice, so a new session can reopen it
    panel.dataset.page = id;
    view = pages[id].make(deps);
    title.textContent = pages[id].title;
    slot.replaceChildren(...(view.action ? [view.action] : []));
    body.replaceChildren(view.el);
    const was = !page.hidden;
    page.hidden = false;
    // A bare page (Up next) has no title row: its header button is the way back.
    page.classList.toggle('is-bare', Boolean(pages[id].bare));
    panel.classList.add('is-activity');
    for (const [k, b] of Object.entries(buttons)) { b.classList.toggle('is-on', k === id); b.setAttribute('aria-pressed', String(k === id)); }
    view.refresh();
    if (!calm()) {
      page.animate([{ opacity: 0, transform: `translateY(${was ? 0 : 10}px)` }, { opacity: 1, transform: 'none' }],
        { duration: was ? 320 : 420, easing: EASE });
    }
  }

  function close() {
    view?.destroy?.();
    view = null;
    current = null;
    saveChoice(null); // Back is a choice too: the next session starts at the conversation
    delete panel.dataset.page;
    panel.dispatchEvent(new CustomEvent('assistant-page', { detail: { page: null } }));
    for (const b of Object.values(buttons)) { b.classList.remove('is-on'); b.setAttribute('aria-pressed', 'false'); }
    const done = () => { if (!current) { page.hidden = true; panel.classList.remove('is-activity'); } };
    if (calm()) { done(); return; }
    page.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(6px)' }], { duration: 260, easing: EASE }).finished.then(done, done);
    // The chat returns as the page leaves, rather than after it.
    panel.classList.remove('is-activity');
    panel.querySelector('.panel-scroll')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: EASE });
  }

  /** A page another module owns; its button (`view-<id>`) is already in the header. */
  function register(id, def) {
    pages[id] = def;
    buttons[id] = def.button || document.getElementById(`view-${id}`);
    buttons[id].addEventListener('click', () => show(id));
  }

  for (const [id, b] of Object.entries(buttons)) b.addEventListener('click', () => show(id));
  overflow(panel.querySelector('.assistant-head'));
  back.addEventListener('click', close);
  // New conversation (the header's pencil) shows the chat it starts.
  document.getElementById('assistant-new')?.addEventListener('click', () => { if (current) close(); });
  // A reminder's notification clicked: the panel opens on Reminders (now, or when this window opens).
  const showReminders = () => { panel.dataset.open = 'true'; if (current !== 'schedule') show('schedule'); };
  panel.closest('.body-row').addEventListener('assistant-layout', e => { if (!e.detail.wide && current && current !== 'community') close(); });
  scheduleAttention({ api });
  api.reminders.onShow(showReminders);
  api.reminders.takeShow().then((pending) => { if (pending) showReminders(); }, () => {});
  /** Reopen the tool the last session left on screen. A page another flow already opened
   *  (a reminder's notification) keeps its place: the explicit boot path wins. */
  async function restore() {
    if (current) return;
    const saved = (await api.prefs?.get().catch(() => null))?.panelPage ?? null;
    const id = pageToRestore(saved, Boolean(pages[saved]));
    if (id && !current) show(id);
  }
  return { show, close, register, restore, reveal: id => view?.reveal?.(id), get page() { return current; } };
}

/** Edit history and assistant activity share one place while keeping their existing controls. */
function combinedHistory(deps) {
  const root = el('div', 'hx');
  const tabs = el('div', 'hx-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'History');
  const body = el('div');
  let view;
  let current = 'edits';
  for (const [id, label] of [['edits', 'Edit history'], ['ai', 'AI activity']]) {
    const button = el('button', id === current ? 'is-on' : null, label);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(id === current));
    button.addEventListener('click', () => {
      if (current === id) return;
      current = id;
      for (const tab of tabs.children) {
        const selected = tab === button;
        tab.classList.toggle('is-on', selected);
        tab.setAttribute('aria-selected', String(selected));
      }
      view?.destroy?.();
      view = historyView(current, deps);
      body.replaceChildren(view.el);
      view.refresh();
    });
    tabs.append(button);
  }
  view = historyView(current, deps);
  body.append(view.el);
  root.append(tabs, body);
  return { el: root, refresh: () => view.refresh(), destroy: () => view.destroy?.() };
}

/** The header's page buttons, as many as fit; the rest in a ⋯ menu, in the same order. */
function overflow(head) {
  const tools = head?.querySelector('.assistant-tools');
  if (!tools) return;
  const more = el('button', 'assistant-more');
  more.type = 'button';
  more.title = 'More pages';
  more.setAttribute('aria-label', 'More pages');
  more.append(icon('more'));
  more.hidden = true;
  tools.insertBefore(more, document.getElementById('assistant-new'));
  const pageButtons = () => [...tools.querySelectorAll(':scope > button[id^="view-"]')];
  let tucked = [];
  function fit() {
    for (const b of tucked) b.hidden = false;
    tucked = [];
    more.hidden = true;
    const all = pageButtons();
    // Room is the head's own width; the spacer gives way first, then buttons from the end.
    for (let i = all.length - 1; i >= 0 && head.scrollWidth > head.clientWidth + 1; i--) {
      if (more.hidden) more.hidden = false;
      all[i].hidden = true;
      tucked.unshift(all[i]);
    }
  }
  more.addEventListener('click', () => {
    const r = more.getBoundingClientRect();
    menu(r.right - 200, r.bottom + 6, tucked.map((b) => ({ label: b.title, run: () => b.click() })));
  });
  new ResizeObserver(() => fit()).observe(head);
}
