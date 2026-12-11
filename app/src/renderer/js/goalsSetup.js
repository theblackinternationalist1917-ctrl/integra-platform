import { registerBookmarkOpener } from './bookmarks.js';
import { networkVariants } from './networkVariants.js';
/*
 * Goals, connected to the window: the light bulb at the centre of the title bar (and ⇧G) swaps
 * the note for the Goals pane and back. The note stays open underneath — the pane takes the
 * editor's place, not its state — so coming back is instant and nothing is lost mid-sentence.
 *
 * The bulb lights while Goals is open, and carries a small crimson dot while anything is overdue
 * or due within a day. A reminder clicked in Notification Centre opens the pane at its goal.
 *
 * A note opened while Goals is showing — from the file tree, a goal's materials, search, quick
 * open or a link — opens beside it: Goals on the left, the note on the right, half each, a divider
 * between them to drag. The assistant panel folds away to make the room, and comes back when the
 * note closes. Closing the note (its ×, or ⌘W) gives Goals the whole width back; closing Goals
 * gives it to the note.
 *
 * Up next (goalPath.js) is one of the assistant panel's pages, open or not with Goals: the goal
 * you are on, then the ones after it, top down — progress to watch while doing the work.
 *
 * The same rule for the assistant: opened beside Goals — as the side panel or expanded — the two
 * get about half each. Leaving Goals gives the assistant its usual width back.
 *
 * Curriculum (curriculumView.js; the book beside the bulb, and ⇧C) takes the same place in the
 * same way: one destination at a time, switching between them directly, with everything above —
 * the note kept underneath, a note opened beside it, the assistant at half — the same for both.
 */

import { goalsView } from './goalsView.js';
import { curriculumView } from './curriculumView.js';
import { curriculumProgress } from './curriculumProgress.js';
import { goalPath } from './goalPath.js';
import { attention, derive, find, setStatus } from './goalsModel.js';
import { el, motion } from './goalsKit.js';
import { windowAxis } from './windowAxis.js';
import { asGoalPlan } from './planBoardModel.js';
import { centreSplit } from './centreSplit.js';
import { refsOpen } from './refsOpen.js';
import { centreViews, setAttention } from './centreViews.js';

export function goalsSetup({ api, els, editor, tree, keymap, getFiles, closeNote, pages }) {
  const center = document.querySelector('.center');
  const bulb = document.getElementById('toggle-goals');
  const book = document.getElementById('toggle-curriculum');
  windowAxis(center); // the note's centred pieces on the bulb's axis
  const section = el('section', 'goals');
  section.hidden = true;
  section.setAttribute('aria-label', 'Goals');
  document.getElementById('editor-head').after(section);
  const courseSection = el('section', 'goals curriculum');
  courseSection.hidden = true;
  courseSection.setAttribute('aria-label', 'Curriculum');
  section.after(courseSection);
  let isOpen = false;
  let side = { active: false }; // the note beside Goals (centreSplit.js), set up below
  let active = 'goals'; // which destination is in the note's place
  const titles = { goals: '', curriculum: '' };
  const NAMES = { goals: 'Goals', curriculum: 'Curriculum' };
  const crumbFor = () => (titles[active] ? `${NAMES[active]} › ${titles[active]}` : NAMES[active]);
  let crumbBefore = '';
  let release = null;
  let plans = [];
  let upNext = null; // Up next, a page of the assistant panel (goalPath.js)
  // Goals covers the current note without tearing down its editor or moving either side panel.
  let away = null; // { note } from before Goals opened

  const view = goalsView(section, {
    api, getFiles,
    pushEscape: (fn) => keymap.pushEscape(fn),
    openSettings: () => document.getElementById('settings').click(),
    // A material opened from a goal: the note comes up in the editor (and Goals steps aside).
    openPath: (path) => (/\.(md|markdown|txt)$/i.test(path) ? tree.onOpen(path) : tree.onOpenFile(path)),
    openCurriculum: (id) => openCurriculum(id, true),
    onTitle: (text) => { titles.goals = text; if (isOpen && !side.active && active === 'goals') els.crumb.textContent = crumbFor(); upNext?.refresh(); },
    onChange: (next) => { plans = next; mark(); upNext?.refresh(); },
    onState: () => upNext?.refresh(),
  });
  const courses = curriculumView(courseSection, {
    api, getFiles,
    pushEscape: (fn) => keymap.pushEscape(fn),
    openSettings: () => document.getElementById('settings').click(),
    onTitle: (text) => { titles.curriculum = text; if (isOpen && !side.active && active === 'curriculum') els.crumb.textContent = crumbFor(); },
    onState: () => learn?.refresh(),
  });
  const goalNetworks = networkVariants({ api, section, feature: 'goals', onPersonal: () => view.load() });
  const courseNetworks = networkVariants({ api, section: courseSection, feature: 'curriculum', onPersonal: () => courses.load() });
  // Learning, a page of the assistant panel: the course open here, else the one last opened.
  const learn = curriculumProgress({ pages, api, open: (id, shared) => openCurriculum(id, shared),
    current: () => (isOpen && active === 'curriculum' && courses.current ? { id: courses.current.course.id } : null) });
  const viewOf = (which = active) => (which === 'goals' ? view : courses);
  const sectionOf = (which = active) => (which === 'goals' ? section : courseSection);
  upNext = goalPath({
    pages,
    // With Goals open, the pane's own copy; closed, the plans this module keeps for the bulb.
    plan: () => (isOpen && active === 'goals' ? view.plan : null),
    plans: () => (isOpen ? view.plans : plans),
    open: (planId, nodeId) => focus({ planId, nodeId }),
    reload: () => (isOpen ? null : refresh()),
    async markDone(planId, nodeId) {
      if (isOpen) { await view.markDone(planId, nodeId); return; }
      const source = (await api.boards.list()).find(p => p.key === planId)?.source; if (!source) return;
      const doc = await api.boards.inspect(source);
      await api.boards.complete({ operationId: crypto.randomUUID(), source, expectedRevision: doc.revision, item: nodeId, value: true });
      await refresh();
    },
  });

  function mark() {
    const n = attention(plans);
    setAttention(bulb, n > 0, n ? `Goals, ${n} due or overdue` : 'Goals');
    centreViews.setViewAttention('goals', n > 0, n ? `${n} due` : '');
  }

  /** Show one destination in the place; the other steps aside. */
  function show(which) {
    active = which; (which === 'goals' ? goalNetworks : courseNetworks).refresh().catch(() => {});
    section.hidden = which !== 'goals';
    courseSection.hidden = which !== 'curriculum';
    for (const [button, on] of [[bulb, which === 'goals'], [book, which === 'curriculum']]) {
      button?.classList.toggle('is-on', isOpen && on);
      button?.setAttribute('aria-pressed', String(isOpen && on));
    }
    if (!side.active) els.crumb.textContent = crumbFor();
    centreViews.sync();
  }

  async function open(which = 'goals') {
    if (isOpen) {
      if (which === active) return;
      show(which);
      motion(sectionOf(), [{ opacity: 0.8 }, { opacity: 1 }], { duration: 100 });
      await viewOf().load();
      return;
    }
    isOpen = true;
    primeWide();
    away = { note: editor.path || null };
    // The note remains mounted underneath. Autosave continues; a visual toggle needs no disk round trip.
    crumbBefore = els.crumb.textContent;
    center.classList.add('is-goals');
    show(which);
    release = keymap.pushEscape(() => { if (!viewOf().back()) close(); });
    motion(sectionOf(), [{ opacity: 0.8 }, { opacity: 1 }], { duration: 120 });
    await viewOf().load();
  }

  function close({ restore = true } = {}) {
    if (!isOpen) return;
    isOpen = false;
    // Side by side, the note is what stays: it takes the whole width.
    if (side.active) { crumbBefore = els.crumb.textContent; side.close({ animate: false }); }
    unbalance();
    upNext.refresh();
    release?.(); release = null;
    for (const button of [bulb, book]) { button?.classList.remove('is-on'); button?.setAttribute('aria-pressed', 'false'); }
    els.crumb.textContent = crumbBefore;
    centreViews.sync();
    const back = away; away = null;
    const done = () => {
      if (isOpen) return;
      section.hidden = true;
      courseSection.hidden = true;
      center.classList.remove('is-goals');
      // The note that was open before Goals, unless another took its place meanwhile.
      if (restore && back?.note && !editor.path) Promise.resolve(tree.onOpen(back.note)).catch(() => {});
      requestAnimationFrame(() => editor.view?.requestMeasure());
    };
    // Dismiss on the click, rather than keeping the old pane over the note during an exit fade.
    done();
  }

  const toggle = (which = 'goals') => (isOpen && active === which ? close() : open(which));
  // Registered as one group: switching between them is direct; anything else steps aside.
  for (const [id, button, label] of [['goals', bulb, 'Goals'], ['curriculum', book, 'Curriculum']]) {
    centreViews.register({ id, button, label, group: 'pane', open: () => open(id), close: (o) => close(o), isOpen: () => isOpen && active === id });
  }
  async function openCurriculum(id, shared = false) { await open('curriculum'); if (id) await courses.open(id, shared); }

  // --- side by side (centreSplit.js) -------------------------------------------------------------
  side = centreSplit({
    api, els, editor, tree, center, anchor: courseSection, closeNote, isOpen: () => isOpen,
    // Escape belongs to the note while it is beside Goals (Vim, the find panel, a menu).
    onSplit: () => { release?.(); release = null; },
    onUnsplit: ({ animate }) => {
      if (!isOpen) return;
      release = keymap.pushEscape(() => { if (!viewOf().back()) close(); });
      els.crumb.textContent = crumbFor();
      if (animate) motion(sectionOf(), [{ opacity: 0.6 }, { opacity: 1 }], { duration: 200 });
    },
  });

  // --- the assistant beside Goals: half each ------------------------------------------------------
  const row = document.querySelector('.body-row');
  const rootStyle = document.documentElement.style;
  let kept = null; // the widths before Goals changed them: {right, wide, setRight, setWide}
  const half = () => {
    const leftOpen = els.panelLeft.dataset.open === 'true';
    const resizers = [...row.querySelectorAll('.resizer')].reduce((n, r) => n + r.offsetWidth, 0);
    const room = row.getBoundingClientRect().width - (leftOpen ? els.panelLeft.getBoundingClientRect().width : 0) - resizers;
    return `${Math.round(room / 2)}px`;
  };
  const keep = () => { kept ||= { right: rootStyle.getPropertyValue('--right-width'), wide: row.style.getPropertyValue('--wide-center') }; };
  /** Expanded, Goals is the column beside the assistant: half, set on opening Goals so that
      expanding the assistant animates straight to it. */
  function primeWide() { keep(); kept.setWide = half(); row.style.setProperty('--wide-center', kept.setWide); }
  /** The side panel opened beside Goals: it takes half. */
  function balance() {
    if (!isOpen || side.active || els.panelRight.dataset.open !== 'true' || row.classList.contains('is-assistant-wide')) return;
    if (els.panelRight.dataset.sized === 'standard') return; // opened by its hotkey: standard width
    keep();
    kept.setRight = half();
    rootStyle.setProperty('--right-width', kept.setRight);
  }
  /** Out of Goals: the assistant's own widths back, unless they were dragged meanwhile. */
  function unbalance() {
    if (!kept) return;
    const back = (style, name, before, set) => {
      // Only a width Goals set, and nobody has changed since (a drag, a panel hotkey), is put back.
      if (!set || style.getPropertyValue(name) !== set) return;
      if (before) style.setProperty(name, before); else style.removeProperty(name);
    };
    back(rootStyle, '--right-width', kept.right, kept.setRight);
    back(row.style, '--wide-center', kept.wide, kept.setWide);
    kept = null;
  }
  new MutationObserver(() => balance()).observe(els.panelRight, { attributes: true, attributeFilter: ['data-open'] });

  const focus = async (target) => { await open('goals'); await view.focus(target); };
  api.goals.onFocus(focus);
  api.goals.onChanged(() => { if (isOpen && active === 'goals') view.load(); else refresh(); if (isOpen && active === 'curriculum') courses.changed(); });
  const refresh = async () => { try { plans = await Promise.all((await api.boards.list()).map(async p => asGoalPlan(await api.boards.inspect(p.source)))); mark(); upNext.refresh(); } catch { /* next tick */ } };
  refresh();
  setInterval(refresh, 5 * 60000);
  registerBookmarkOpener('board', async key => { await centreViews.open('goals'); await view.focus({ planId: key }); });
  registerBookmarkOpener('course', async id => { await centreViews.open('curriculum'); await courses.open(id, false); });
  registerBookmarkOpener('shared-course', async id => { await centreViews.open('curriculum'); await courses.open(id, true); });
  refsOpen({ api, tree, goals: { openPlan: (planId, nodeId) => focus({ planId, nodeId }), openCurriculum }, pages });
  api.goals.takeFocus().then((target) => target && focus(target)).catch(() => {});

  return { get context() { return isOpen && active === 'goals' && view.plan ? { plan: view.plan.id, selected: view.selectedGoal } : null; },
    toggle: () => toggle('goals'), toggleCurriculum: () => toggle('curriculum'), open, close, openPlan: (planId, nodeId) => focus({ planId, nodeId }), openCurriculum, courses,
    save: () => ((active === 'goals' ? goalNetworks : courseNetworks).active ? (active === 'goals' ? goalNetworks : courseNetworks).save() : active === 'goals' ? view.save() : undefined), get isOpen() { return isOpen; }, get split() { return side.active; } };
}
