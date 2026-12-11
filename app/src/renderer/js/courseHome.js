/*
 * A course's own page: what it is, how far along you are, and the way through it — units, each a
 * short run of lessons and practice, every row showing whether it is done, next, or still locked.
 * The one button at the top always says what to do next. No editing here: a course is taken as
 * written (a teacher's course reads the same for the whole class).
 *
 * A curriculum shared with a group (curricula/shared.js) reads the same, with two differences:
 * nothing is locked — you may study ahead of the group — and each lesson and set has its own
 * "mark complete", your declaration to the group, kept apart from passing or finishing it. A unit
 * shows the group's cue once everyone required has declared theirs.
 *
 * A Dynamic course adds what is yours alone (`learning`, from main/curricula/learning.js): the quick
 * check until it is taken or skipped, the next step suggested from what you have shown, and each
 * objective's state. Nothing is locked; parts AI teaches say so.
 */

import { el, gicon, iconButton, motion } from './goalsKit.js';
import { STATES } from './learningModel.js';
import { itemLabel } from './courseFormat.js';
import { unitGlossary } from './courseReference.js';

const finished = (progress, item) => Boolean(progress.lessons[item.id]?.done || progress.practice[item.id]?.passed);

/** Every item in order with its state: done, next (the first not done), or locked after it. */
export function states(course, progress, { ahead = false } = {}) {
  const out = [];
  let open = true;
  for (const unit of course.units) {
    for (const item of unit.items) {
      const done = finished(progress, item);
      out.push({ unit, item, state: done ? 'done' : open ? 'next' : ahead ? 'open' : 'locked' });
      if (!done) open = false;
    }
  }
  return out;
}

export function courseHome(host, { onBack, onStart, onReview, onShare, onDeclare, onQuick, onItemMenu }) {
  const root = el('section', 'ch');
  root.hidden = true;
  host.appendChild(root);

  let shown = null;
  function render(course, progress, shared = null, learning = null) {
    const all = states(course, progress, { ahead: !!shared || course.mode === 'dynamic' });
    const done = all.filter((x) => x.state === 'done').length;
    const suggested = learning?.suggestion && all.find((x) => x.item.id === learning.suggestion.item);
    const next = suggested || all.find((x) => x.state === 'next');

    const top = el('header', 'ch-bar');
    const back = iconButton('back', 'All courses', 'g-secondary cr-back', 'Courses');
    back.addEventListener('click', onBack);
    top.append(back, el('span', 'ch-bar-title', course.title));

    const hero = el('div', 'ch-hero');
    const kicker = [course.mode === 'dynamic' ? 'Dynamic' : 'Fixed', shared?.groupName || (shared ? 'Whole vault' : ''), course.subject, course.level].filter(Boolean).join(' · ');
    hero.appendChild(el('span', 'ch-kicker', kicker));
    hero.appendChild(el('h1', 'ch-title', course.title));
    if (course.summary) hero.appendChild(el('p', 'ch-summary', course.summary));
    const meter = el('div', 'ch-meter');
    const track = el('div', 'ch-track');
    const fill = el('span', 'ch-fill');
    track.appendChild(fill);
    meter.append(track, el('span', 'ch-meter-text', `${done} of ${all.length} complete`));
    const width = `${(done / all.length) * 100}%`;
    if (course.id === shown) fill.style.width = width; else requestAnimationFrame(() => { fill.style.width = width; });
    const row = el('div', 'ch-actions');
    if (next) {
      const go = el('button', 'g-primary ch-go');
      go.type = 'button';
      go.append(el('span', null, suggested?.why === 'revisit' ? 'Revisit' : suggested ? 'Suggested' : done ? 'Continue' : 'Start'), el('span', 'ch-go-next', next.item.title));
      go.addEventListener('click', () => onStart(next.unit, next.item));
      row.appendChild(go);
    } else {
      const medal = el('span', 'ch-complete');
      medal.append(gicon('check'), el('span', null, 'Course complete'));
      row.appendChild(medal);
    }
    // A draft is reviewed before it is handed out; an approved course can be shared as a file.
    if (course.status !== 'draft' && !shared) {
      const share = el('button', 'g-secondary', 'Share as a file…');
      share.type = 'button';
      share.addEventListener('click', () => onShare?.());
      row.appendChild(share);
    }
    const facts = el('span', 'ch-facts', [course.author && `By ${course.author}`, `Pass mark ${course.passMark}%`].filter(Boolean).join(' · '));
    row.appendChild(facts);
    if (course.status === 'draft') {
      const banner = el('div', 'ch-draft');
      const words = el('div');
      words.append(el('strong', null, 'Draft — review it before handing it out'),
        el('p', null, 'Review the readings, glossary, figures and answer keys for accuracy and suitability before approving this AI-written course.'));
      const review = el('button', 'g-primary', 'Review and approve');
      review.type = 'button';
      review.addEventListener('click', () => onReview?.());
      banner.append(gicon('edit'), words, review);
      hero.appendChild(banner);
    }
    hero.append(meter, row);
    if (learning?.quick && !learning.quick.state && learning.quick.questions.length) {
      const banner = el('div', 'ch-quick');
      const words = el('div');
      words.append(el('strong', null, 'Quick check'), el('p', null, `${learning.quick.questions.length} questions to find where to start. Skip it if you would rather begin at the beginning.`));
      const take = el('button', 'g-primary', 'Take it'), skip = el('button', 'g-secondary', 'Skip');
      take.type = skip.type = 'button';
      take.addEventListener('click', () => onQuick?.(learning.quick.questions));
      skip.addEventListener('click', () => onQuick?.(null));
      banner.append(gicon('spark'), words, take, skip);
      hero.appendChild(banner);
    }
    if (learning) hero.appendChild(objectives(learning));
    // What the writer left out and why: said on the page, never hidden (courseWriter.js).
    if (course.notes?.length) {
      const notes = el('details', 'ch-notes');
      notes.append(el('summary', null, `How this course was checked · ${course.notes.length} note${course.notes.length === 1 ? '' : 's'}`),
        ...course.notes.map((n) => el('p', null, n)));
      hero.appendChild(notes);
    }

    const units = el('ol', 'ch-units');
    course.units.forEach((unit, u) => {
      const li = el('li', 'ch-unit');
      const headRow = el('div', 'ch-unit-head');
      const words = el('div', 'ch-unit-words');
      const unitTitle = el('h2', 'ch-unit-title', unit.title);
      unitTitle.tabIndex = -1;
      words.append(el('span', 'ch-unit-k', `Unit ${u + 1}`), unitTitle);
      if (shared?.units[unit.id]) words.appendChild(el('span', `ch-group${shared.units[unit.id].ready ? ' is-ready' : ''}`, shared.units[unit.id].ready ? 'Group complete' : 'Group in progress'));
      if (unit.summary) words.appendChild(el('p', 'ch-unit-summary', unit.summary));
      headRow.append(words);
      li.id = `ch-unit-${u}`;
      li.appendChild(headRow);
      const list = el('div', 'ch-items');
      if (unit.glossary?.length) li.appendChild(unitGlossary(unit.glossary));
      for (const { item, state } of all.filter((x) => x.unit === unit)) list.appendChild(itemRow(unit, item, state, progress, shared));
      li.appendChild(list);
      units.appendChild(li);
    });

    // The units as a contents list beside the page, where there is room for one.
    const nav = el('nav', 'ch-nav');
    nav.setAttribute('aria-label', 'Units');
    nav.append(el('h2', 'ch-nav-title', 'Course contents'));
    course.units.forEach((unit, u) => {
      const link = el('button', 'ch-nav-link');
      link.type = 'button';
      const total = unit.items.length, mine = unit.items.filter((item) => finished(progress, item)).length;
      link.append(el('span', 'ch-nav-n', String(u + 1)), el('span', 'ch-nav-t', unit.title), el('span', 'ch-nav-c', `${mine}/${total}`));
      link.classList.toggle('is-done', mine === total);
      link.addEventListener('click', () => {
        const unitRow = units.children[u];
        unitRow.scrollIntoView({ block: 'start' });
        unitRow.querySelector('h2').focus({ preventScroll: true });
      });
      nav.appendChild(link);
    });
    const page = el('div', 'ch-page');
    page.append(hero, units);
    const layout = el('div', 'ch-layout');
    layout.append(nav, page);
    root.replaceChildren(top, layout);
    // The units arrive once, when the course opens; a refresh redraws them in place.
    if (course.id === shown) return;
    shown = course.id;
    [...units.children].forEach((n, i) => motion(n, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 300, delay: 60 + i * 50, fill: 'backwards' }));
  }

  function itemRow(unit, item, state, progress, shared) {
    const b = el('button', `ch-item is-${state} is-${item.kind}`);
    b.type = 'button';
    b.disabled = state === 'locked';
    const icon = el('span', 'ch-item-icon');
    const taught = item.approach === 'dynamic';
    icon.appendChild(gicon(state === 'done' ? 'check' : state === 'locked' ? 'lock' : taught ? 'spark' : item.kind === 'practice' ? 'edit' : 'book'));
    const words = el('span', 'ch-item-words');
    words.append(el('span', 'ch-item-kind', `${itemLabel(item.kind)}${taught ? ' · taught by AI' : ''}`), el('span', 'ch-item-title', item.title));
    const best = progress.practice[item.id]?.attempts?.reduce((m, a) => Math.max(m, a.score / a.total), -1);
    const meta = item.kind === 'lesson'
      ? `${item.minutes} min${progress.lessons[item.id]?.step && state !== 'done' ? ' · in progress' : ''}`
      : item.kind === 'reading' ? `${item.sections.length} ${item.sections.length === 1 ? 'section' : 'sections'}`
      : `${taught ? `${item.count} questions, chosen for you` : `${item.questions.length} questions`}${best >= 0 ? ` · best ${Math.round(best * 100)}%` : ''}`;
    b.append(icon, words, el('span', 'ch-item-meta', meta));
    if (state === 'next') b.appendChild(el('span', 'ch-item-up', 'Up next'));
    b.title = state === 'locked' ? 'Finish what comes before it first' : '';
    b.addEventListener('click', () => onStart(unit, item));
    b.addEventListener('contextmenu', (e) => { if (!onItemMenu) return; e.preventDefault(); onItemMenu(unit, item, e.clientX, e.clientY); });
    if (!shared) return b;
    // Your part, declared to the group: separate from finishing the lesson or passing the set.
    const row = el('div', 'ch-item-row');
    const at = shared.items[item.id] || {};
    const mark = el('button', `ch-mark${at.mine?.state === 'complete' ? ' is-on' : ''}`);
    mark.type = 'button';
    mark.disabled = !at.mine || at.mine.state === 'excused' || !shared.assigned;
    mark.append(gicon('check'), el('span', null, at.mine?.state === 'excused' ? 'Excused' : at.mine?.state === 'complete' ? 'Marked complete' : 'Mark complete'));
    mark.setAttribute('aria-pressed', String(at.mine?.state === 'complete'));
    mark.title = !shared.assigned ? 'Only the group’s members mark their part' : at.group ? 'Everyone in the group has marked this complete' : '';
    mark.addEventListener('click', () => onDeclare?.(item, at.mine?.state !== 'complete'));
    row.append(b, mark);
    if (at.group) row.classList.add('is-group-done');
    return row;
  }

  /** Each objective's state, for this learner only: never a score, never shown to anyone else. */
  function objectives(learning) {
    const box = el('details', 'ch-learning');
    box.open = true;
    const counts = Object.values(learning.states).reduce((m, x) => ({ ...m, [x.state]: (m[x.state] || 0) + 1 }), {});
    box.appendChild(el('summary', null, `Your learning · ${counts.demonstrated || 0} of ${learning.objectives.length} shown · only you see this`));
    const list = el('ul', 'ch-objectives');
    for (const o of learning.objectives) {
      const st = learning.states[o.id]?.state || 'unassessed';
      const li = el('li', `ch-objective is-${st}`);
      li.append(el('span', 'ch-objective-t', o.text), el('span', `ch-state is-${st}`, STATES[st]));
      list.appendChild(li);
    }
    box.appendChild(list);
    return box;
  }

  return { render, show() { root.hidden = false; }, hide() { root.hidden = true; shown = null; }, get isOpen() { return !root.hidden; } };
}
