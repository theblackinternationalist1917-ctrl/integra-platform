/*
 * Learning: one of the assistant panel's pages (activity.js), beside Up next — a course as a
 * report you keep for yourself rather than a chain of goals. How far through it you are, the one
 * thing to do next, each unit's share, and what only you can see: your practice scores and how
 * your lesson checks went. For a course shared with a group, the group's cue sits beside each
 * unit, apart from your own progress — finishing ahead of the group is still finishing.
 *
 * It follows the course open in Curriculum; with Curriculum closed, the one last opened. For a
 * Dynamic course it also shows each objective's state, and written answers waiting to be assessed.
 */

import { el, gicon, ring } from './goalsKit.js';
import { STATES } from './learningModel.js';

const LAST = 'integra:curriculum:last';
const finished = (progress, item) => Boolean(progress.lessons[item.id]?.done || progress.practice[item.id]?.passed);

export function curriculumProgress({ pages, api, open, current }) {
  let live = null;
  pages.register('learn', {
    title: 'Learning',
    make() {
      const root = el('div', 'lp');
      let ticket = 0;
      live = {
        el: root,
        refresh() { const mine = ++ticket; draw(root).then((parts) => { if (mine === ticket && parts) root.replaceChildren(...parts); }); },
        destroy() { live = null; },
      };
      return live;
    },
  });

  async function choose() {
    const [own, shared] = await Promise.all([api.courses.list().catch(() => []), api.curricula.list().catch(() => ({ curricula: [] }))]);
    const all = [...shared.curricula.filter((c) => c.assigned), ...own];
    const here = current();
    let last = null;
    try { last = localStorage.getItem(LAST); } catch { /* none */ }
    const pick = all.find((c) => c.id === here?.id) || all.find((c) => c.id === last) || [...all].sort((a, b) => (b.touched || 0) - (a.touched || 0))[0];
    return { all, pick };
  }

  async function draw() {
    const { all, pick } = await choose();
    if (!pick) {
      const empty = el('div', 'gp-empty');
      empty.append(gicon('book', 'g-icon gp-empty-icon'), el('p', null, 'No courses yet. The book opens Curriculum.'));
      return [empty];
    }
    let opened;
    try { opened = pick.shared ? await api.curricula.open(pick.id) : await api.courses.open(pick.id); } catch { return null; }
    const { course, progress, shared } = opened;
    const items = course.units.flatMap((u) => u.items.map((item) => ({ unit: u, item })));
    const done = items.filter(({ item }) => finished(progress, item)).length;
    const next = items.find(({ item }) => !finished(progress, item));

    // The course: its name (steps to the next course, if there is one), Fixed or Dynamic, and whose.
    const head = el(all.length > 1 ? 'button' : 'div', 'lp-course');
    if (all.length > 1) {
      head.type = 'button';
      head.title = 'Next course';
      head.addEventListener('click', () => {
        const i = all.findIndex((c) => c.id === pick.id);
        try { localStorage.setItem(LAST, all[(i + 1) % all.length].id); } catch { /* this session only */ }
        live?.refresh();
      });
    }
    head.append(el('span', 'lp-kicker', [pick.mode === 'dynamic' ? 'Dynamic' : 'Fixed', pick.shared ? pick.groupName || 'Whole vault' : null].filter(Boolean).join(' · ')),
      el('span', 'lp-title', course.title));

    // Yours: a ring of the share done, and the one thing to do next.
    const mine = el('div', 'lp-mine');
    const share = items.length ? done / items.length : 0;
    const dial = el('div', 'lp-dial');
    dial.append(ring(share, 64, 4, 'g-ring lp-ring'), el('span', 'lp-pct', `${Math.round(share * 100)}%`));
    const words = el('div', 'lp-words');
    words.append(el('span', 'lp-count', `${done} of ${items.length} done`));
    if (next) {
      const go = el('button', 'lp-next');
      go.type = 'button';
      go.append(el('span', 'lp-next-k', next.item.kind === 'reading' ? 'Next reading' : next.item.kind === 'lesson' ? 'Next lesson' : 'Next practice'), el('span', 'lp-next-t', next.item.title));
      go.addEventListener('click', () => open(pick.id, !!pick.shared));
      words.appendChild(go);
    } else words.appendChild(el('span', 'lp-next-t', 'Course complete'));
    mine.append(dial, words);

    // Each unit: your share of it; for a shared course, the group's cue beside it.
    const units = el('ol', 'lp-units');
    for (const unit of course.units) {
      const n = unit.items.filter((item) => finished(progress, item)).length;
      const li = el('li', 'lp-unit');
      const bar = el('span', 'lp-bar');
      const fill = el('span', 'lp-bar-fill');
      fill.style.width = `${(n / unit.items.length) * 100}%`;
      bar.appendChild(fill);
      const top = el('div', 'lp-unit-top');
      top.append(el('span', 'lp-unit-t', unit.title), el('span', 'lp-unit-n', `${n}/${unit.items.length}`));
      li.append(top, bar);
      if (shared?.units[unit.id]) {
        const ready = shared.units[unit.id].ready;
        li.appendChild(el('span', `lp-group${ready ? ' is-ready' : ''}`, ready ? 'Group complete' : 'Group in progress'));
      }
      units.appendChild(li);
    }

    // Only yours: practice scores and the lesson checks, never sent to anyone.
    const evidence = el('section', 'lp-evidence');
    evidence.appendChild(el('h3', 'lp-h', 'Only you see this'));
    const sets = items.filter(({ item }) => item.kind === 'practice');
    for (const { item } of sets) {
      const at = progress.practice[item.id];
      const best = at?.attempts?.reduce((m, a) => Math.max(m, a.score / a.total), -1) ?? -1;
      const row = el('div', 'lp-row');
      row.append(el('span', 'lp-row-t', item.title),
        el('span', `lp-row-v${at?.passed ? ' is-pass' : ''}`, best >= 0 ? `best ${Math.round(best * 100)}% · ${at.attempts.length} ${at.attempts.length === 1 ? 'try' : 'tries'}` : 'not tried'));
      evidence.appendChild(row);
    }
    const checks = Object.values(progress.checks || {});
    if (checks.length) {
      const row = el('div', 'lp-row');
      row.append(el('span', 'lp-row-t', 'Lesson checks'), el('span', 'lp-row-v', `${checks.filter((c) => c.first).length} of ${checks.length} right first time`));
      evidence.appendChild(row);
    }
    if (!sets.length && !checks.length && course.mode !== 'dynamic') evidence.appendChild(el('p', 'lp-quiet', 'Nothing answered yet.'));
    if (course.mode === 'dynamic') {
      const view = await api.learning.view(pick.shared ? { workflow: pick.id } : { course: pick.id }).catch(() => null);
      for (const o of view?.objectives || []) {
        const st = view.states[o.id]?.state || 'unassessed';
        const row = el('div', 'lp-row');
        row.append(el('span', 'lp-row-t', o.text), el('span', `lp-row-v lp-state is-${st}`, STATES[st]));
        evidence.appendChild(row);
      }
      if (view?.pending) evidence.appendChild(el('p', 'lp-quiet', `${view.pending} written answer${view.pending === 1 ? '' : 's'} waiting to be assessed`));
    }
    return [head, mine, units, evidence];
  }

  return { refresh() { live?.refresh(); } };
}
