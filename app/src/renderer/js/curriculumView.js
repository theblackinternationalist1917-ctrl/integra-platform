/*
 * Curriculum (⇧C): learning, apart from Goals. A library page — the course to continue, courses
 * shared with your groups, your own — and, once one is opened, its own page (courseHome.js) with
 * lessons (courseLesson.js) and practice (coursePractice.js) over it. Writing a course, reviewing
 * one, and handing it on as a file or to a group of the shared vault all start here.
 *
 * A course is Fixed — written once, checked by Integra, studied without AI, ever — or Dynamic:
 * written parts beside parts AI teaches from stable ideas and checks (courseTutor.js), practice
 * shaped for each learner (courseAdaptive.js), and a private learning record. The owner of a
 * course can convert it from one to the other (courseApproach.js).
 *
 * A shared course is marked here as any course is, from this person's own copy (curricula/shared.js);
 * what the group sees is only each person's "mark complete".
 */

import { bookmarkButton, bookmarkKey } from './bookmarks.js';
import { el, gicon, iconButton, motion, plainError } from './goalsKit.js';
import { confirm } from './goalsMenus.js';
import { menu } from './contextMenu.js';
import { addToQuickNote } from './refsMake.js';
import { courseStepLink } from './refsLinks.js';
import { courseHome, states } from './courseHome.js';
import { courseLesson } from './courseLesson.js';
import { coursePractice } from './coursePractice.js';
import { courseInspect } from './courseInspect.js';
import { goalsWizard } from './goalsWizard.js';
import { courseTutor } from './courseTutor.js';
import { courseAdaptive } from './courseAdaptive.js';
import { convertCourse } from './courseApproach.js';

const SAMPLE = 'sample-ratios-rates-growth';
const LAST = 'integra:curriculum:last';

export function curriculumView(section, { api, getFiles, pushEscape, openSettings, onTitle, onState }) {
  const head = el('header', 'gv-head cu-head');
  const back = iconButton('back', 'All courses', 'g-btn gv-back');
  const heading = el('div', 'gv-heading'), title = el('h1', 'gv-title cu-title', 'Curriculum'), sub = el('span', 'gv-sub');
  heading.append(title, sub);
  const write = el('button', 'g-primary cu-write');
  write.type = 'button';
  write.append(gicon('plus'), el('span', null, 'New course'));
  let bookmarkTarget = null;
  const bookmark = bookmarkButton(() => bookmarkTarget);
  head.append(back, heading, bookmark, write);
  const body = el('div', 'gv-body');
  const library = el('div', 'gv-page cu-library');
  const page = el('div', 'gv-page ch-host');
  page.hidden = true;
  const toast = el('div', 'gv-toast');
  toast.setAttribute('role', 'status');
  body.append(library, page, toast);
  section.append(head, body);

  let current = null; // { course, progress, shared? }
  let lists = { own: [], shared: { shared: false, curricula: [], groups: [] } };
  const flash = (text) => { toast.textContent = text; toast.classList.add('is-on'); clearTimeout(toast.timer); toast.timer = setTimeout(() => toast.classList.remove('is-on'), 4000); };

  // The players mark a shared course from this person's copy of it, a personal one from its file.
  const study = { courses: {
    check: (...args) => (current?.shared ? api.curricula : api.courses).check(...args),
    step: (...args) => (current?.shared ? api.curricula : api.courses).step(...args),
    submit: (...args) => (current?.shared ? api.curricula : api.courses).submit(...args),
  } };
  const home = courseHome(page, { onBack: () => close(), onStart: (unit, item) => start(unit, item),
    onReview: () => current && inspect.open(current.course.id), onShare: () => current && exportFile(current.course.id),
    onDeclare: (item, value) => declare(item, value), onQuick: (list) => quickCheck(list),
    onItemMenu: (unit, item, x, y) => {
      if (current.shared) return; // a shared course has no address on this computer
      const link = courseStepLink(current.course, unit, item);
      menu(x, y, [{ label: 'Copy link', run: () => navigator.clipboard.writeText(link).then(() => flash('Link copied')) },
        { label: 'Add to quick note…', run: () => addToQuickNote({ api, setStatus: flash }, [link], x, y) }]);
    } });
  /** Where a course's learning lives: one of your own, or one shared with you. */
  const where = () => (current.shared ? { workflow: current.shared.workflow } : { course: current.course.id });
  const learn = async () => { current.learning = current.course.mode === 'dynamic' ? await api.learning.view(where()).catch(() => null) : null; };
  const after = (progress) => {
    current.progress = progress;
    home.render(current.course, progress, current.shared, current.learning);
    learn().then(() => current && home.render(current.course, current.progress, current.shared, current.learning));
    const next = states(current.course, progress, { ahead: !!current.shared || current.course.mode === 'dynamic' }).find((x) => x.state === 'next');
    return next ? { next: next.item, open: () => start(next.unit, next.item) } : null;
  };
  const lesson = courseLesson(body, { api: study, pushEscape, onFinished: after, onClose: () => refresh() });
  const practice = coursePractice(body, { api: study, pushEscape, onFinished: after, onClose: () => refresh() });
  const tutor = courseTutor(body, { api, pushEscape, onClose: () => refresh() });
  const adaptive = courseAdaptive(body, { api, pushEscape, onClose: () => refresh() });
  const inspect = courseInspect(body, { api, pushEscape, onChanged: (_id, error) => (error ? flash(error) : refresh().then(load)) });
  const wizard = goalsWizard(body, { api, getFiles, pushEscape, openSettings, modes: ['course'], ai: () => ({ ok: true }),
    onCourse: (course) => load().then(() => open(course.id)) });

  async function load() {
    const [own, shared] = await Promise.all([
      api.courses.list().catch(() => []),
      api.curricula.list().catch(() => ({ shared: false, curricula: [], groups: [] })),
    ]);
    lists = { own, shared };
    draw();
  }

  function draw() {
    const { own, shared } = lists;
    const mine = shared.curricula.filter((c) => c.assigned), vault = shared.curricula.filter((c) => !c.assigned);
    const all = [...mine, ...own];
    if (!current) sub.textContent = `${all.length} course${all.length === 1 ? '' : 's'} · Fixed`;
    const sections = [];
    // The one to pick up again: the last opened, else the most recently studied, unless finished.
    let last = null;
    try { last = localStorage.getItem(LAST); } catch { /* no preference */ }
    const resume = all.find((c) => c.id === last && c.next) || all.filter((c) => c.next && c.done).sort((a, b) => (b.touched || 0) - (a.touched || 0))[0];
    if (resume) sections.push(part('Continue', [hero(resume)]));
    if (mine.length) sections.push(part('Shared with you', mine.map(card)));
    sections.push(part('Your courses', [...own.map(card), ...starters(own)]));
    if (vault.length) sections.push(part('In this vault', vault.map(card)));
    const column = el('div', 'cu-column');
    column.append(...sections);
    library.replaceChildren(column);
    onState?.();
  }

  function part(name, children) {
    const part = el('section', 'cu-section');
    const grid = el('div', name === 'Continue' ? 'cu-continue' : 'gh-grid');
    grid.append(...children);
    part.append(el('h2', 'gh-heading', name), grid);
    return part;
  }

  function kicker(c) {
    return [c.mode === 'dynamic' ? 'Dynamic' : 'Fixed', c.shared ? c.groupName || 'Whole vault' : null, c.subject].filter(Boolean).join(' · ');
  }

  function hero(c) {
    const b = el('button', 'gh-card cu-hero');
    b.type = 'button';
    const words = el('div', 'cu-hero-words');
    words.append(el('span', 'cs-kicker', kicker(c)), el('strong', 'gh-title', c.title));
    if (c.summary) words.appendChild(el('p', 'cu-hero-summary', c.summary));
    const side = el('div', 'cu-hero-side');
    const track = el('span', 'cs-track');
    const fill = el('span', 'cs-fill');
    fill.style.width = `${(c.done / Math.max(1, c.items)) * 100}%`;
    track.appendChild(fill);
    const go = el('span', 'g-primary cu-hero-go');
    go.append(el('span', null, 'Continue'), el('span', 'ch-go-next', c.next.title));
    side.append(track, el('span', 'cs-count', `${c.done} of ${c.items}`), go);
    b.append(words, side);
    b.addEventListener('click', () => open(c.id, c.shared));
    return b;
  }

  function card(c) {
    const b = el('button', 'gh-card cs-card');
    b.type = 'button';
    const k = el('span', 'cs-kicker', kicker(c));
    if (c.status === 'draft') k.appendChild(el('span', 'cs-draft', 'Draft'));
    b.appendChild(k);
    b.appendChild(el('strong', 'gh-title', c.title));
    const track = el('span', 'cs-track');
    const fill = el('span', 'cs-fill');
    fill.style.width = `${(c.done / Math.max(1, c.items)) * 100}%`;
    track.appendChild(fill);
    b.appendChild(track);
    const foot = el('span', 'gh-next');
    if (c.next) foot.append(el('span', 'gh-next-k', c.done ? 'Next' : 'Start'), el('span', 'gh-next-t', c.next.title));
    else foot.appendChild(el('span', 'gh-next-t', 'Course complete'));
    b.append(foot, el('span', 'cs-count', c.shared ? `${c.done} of ${c.items} · group ${c.unitsReady} of ${c.units} units` : `${c.done} of ${c.items}`));
    b.addEventListener('click', () => open(c.id, c.shared));
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const { clientX: x, clientY: y } = e;
      if (c.shared) { menu(x, y, [{ label: 'Open', run: () => open(c.id, true) }]); return; }
      const canPublish = lists.shared.shared && lists.shared.admin && lists.shared.enabled && c.status !== 'draft';
      menu(x, y, [{ label: 'Open', run: () => open(c.id) },
        { label: c.status === 'draft' ? 'Review and approve…' : 'Review…', run: () => inspect.open(c.id) },
        { label: 'Share as a file…', disabled: c.status === 'draft', run: () => exportFile(c.id) },
        { label: c.mode === 'dynamic' ? 'Convert to Fixed…' : 'Convert to Dynamic…', run: () => convert(c) },
        ...(lists.shared.shared && lists.shared.admin ? [{ label: 'Share with the vault…', disabled: !canPublish, run: () => publish(c) }] : []), '-',
        { label: 'Remove course…', danger: true, run: () => confirm(x, y, `Remove “${c.title}” and your progress in it`, () => remove(c)) }]);
    });
    return b;
  }

  function starters(own) {
    const out = [];
    const add = (icon, label, tip, run) => {
      const b = el('button', 'gh-card gh-new');
      b.type = 'button';
      b.append(gicon(icon), el('span', null, label));
      b.title = tip;
      b.addEventListener('click', run);
      out.push(b);
    };
    add('spark', 'Write with AI', 'Lessons, visuals and practice from your topics and material', () => wizard.open('course'));
    add('import', 'Open a course file', 'Add a course someone gave you (.integracourse)', () => adding(api.courses.importCourse()));
    if (!own.some((c) => c.id === SAMPLE)) add('book', 'Try the sample course', 'Ratios, Rates and Growth — three short units', () => adding(api.courses.addSample()));
    return out;
  }

  async function adding(promise) {
    try {
      const added = await promise;
      if (!added) return;
      await load();
      open(added.id);
    } catch (e) { flash(plainError(e)); }
  }

  async function exportFile(id) {
    try { const saved = await api.courses.exportCourse(id); if (saved) flash('Course saved as a file'); } catch (e) { flash(plainError(e)); }
  }

  /** An administrator hands a course to the whole vault or one group: everyone required marks their own part. */
  function publish(c) {
    const dialog = el('dialog', 'pb-dialog');
    const target = el('select', 'gd-select');
    target.setAttribute('aria-label', 'Who takes this course');
    const everyone = el('option', '', 'Everyone in the vault');
    everyone.value = '';
    target.append(everyone);
    const groups = lists.shared.groups;
    for (const g of groups.filter((g) => !g.parent)) {
      const o = el('option', '', g.name); o.value = g.id; target.append(o);
      for (const child of groups.filter((x) => x.parent === g.id)) { const s = el('option', '', `${g.name} › ${child.name}`); s.value = child.id; target.append(s); }
    }
    const go = el('button', 'g-primary', 'Share course');
    const cancel = el('button', 'g-secondary', 'Cancel');
    dialog.append(el('h3', '', `Share “${c.title}”`), el('p', 'g-hint', 'Members study it in their own time and mark each lesson and set complete when they are done. A unit is complete for the group when everyone has.'), target, go, cancel);
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    body.append(dialog);
    dialog.showModal();
    const operationId = crypto.randomUUID();
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        const { id } = await api.curricula.publish({ operationId, course: c.id, group: target.value || null });
        dialog.close(); await load(); flash(`Shared with ${target.selectedOptions[0].textContent}`); open(id, true);
      } catch (e) { flash(plainError(e)); go.disabled = false; }
    });
  }

  async function open(id, shared = false) {
    try {
      current = shared ? await api.curricula.open(id) : await api.courses.open(id);
      if (shared) {
        current.shared.groupName = lists.shared.curricula.find((c) => c.id === id)?.groupName || null;
        api.curricula.prepare(id).catch(() => {});
      }
    } catch (e) { flash(plainError(e)); return; }
    try { localStorage.setItem(LAST, id); } catch { /* this session only */ }
    await learn();
    page.hidden = false;
    section.classList.remove('is-press');
    home.render(current.course, current.progress, current.shared, current.learning);
    home.show();
    drawHead();
    motion(page, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260 });
  }

  function close() {
    for (const screen of [lesson, practice, tutor, adaptive]) if (screen.isOpen) screen.close();
    page.hidden = true;
    home.hide();
    current = null;
    section.classList.add('is-press');
    drawHead();
    load();
  }

  async function refresh() {
    if (!current) return;
    try {
      const groupName = current.shared?.groupName;
      current = current.shared ? await api.curricula.open(current.shared.workflow) : await api.courses.open(current.course.id);
      if (current.shared) current.shared.groupName = groupName;
      await learn();
      home.render(current.course, current.progress, current.shared, current.learning);
    } catch { /* kept as shown */ }
    onState?.();
  }

  function start(unit, item) {
    if (!current) return;
    const state = states(current.course, current.progress, { ahead: !!current.shared || current.course.mode === 'dynamic' }).find((x) => x.item.id === item.id)?.state;
    if (state === 'locked') return;
    for (const screen of [lesson, practice, tutor, adaptive]) if (screen.isOpen) screen.close();
    if (item.approach === 'dynamic') {
      if (item.kind === 'lesson') tutor.open(where(), current.course, unit, item); else adaptive.practice(where(), current.course, unit, item);
      return;
    }
    if (item.kind !== 'practice') {
      const at = current.progress.lessons[item.id];
      lesson.open(current.course, unit, item, at && !at.done ? at.step : 0);
    } else practice.open(current.course, unit, item);
  }

  function quickCheck(list) {
    if (!list) { api.learning.quick(where(), null).then(() => refresh()).catch((e) => flash(plainError(e))); return; }
    adaptive.quick(where(), list, current.course.title);
  }

  /** The owner converts their own course; what has no form in the other kind is counted first. */
  async function convert(c) {
    const to = c.mode === 'dynamic' ? 'fixed' : 'dynamic';
    let dropped = 0;
    try { dropped = convertCourse(await api.courses.full(c.id), to).dropped; } catch (e) { flash(plainError(e)); return; }
    const dialog = el('dialog', 'pb-dialog');
    const go = el('button', 'g-primary', `Convert to ${to === 'fixed' ? 'Fixed' : 'Dynamic'}`), cancel = el('button', 'g-secondary', 'Cancel');
    dialog.append(el('h3', '', `Convert “${c.title}” to ${to === 'fixed' ? 'Fixed' : 'Dynamic'}?`),
      el('p', 'g-hint', to === 'fixed'
        ? `Parts AI teaches become written lessons and sets from their ideas, examples and checks, so the course works without AI.${dropped ? ` ${dropped} written-answer prompt${dropped === 1 ? '' : 's'} cannot be assessed without AI and will be left out.` : ''}`
        : 'Every lesson and set stays as written. You gain a private learning record and a quick check, and can let AI teach any lesson from the review page.'),
      go, cancel);
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    body.append(dialog); dialog.showModal();
    go.addEventListener('click', async () => {
      go.disabled = true;
      try { await api.learning.convert(c.id, to); dialog.close(); await load(); flash(`Converted to ${to === 'fixed' ? 'Fixed' : 'Dynamic'}`); }
      catch (e) { flash(plainError(e)); go.disabled = false; }
    });
  }

  /** Your part of a shared course, declared to the group (or taken back). */
  async function declare(item, value) {
    const shared = current?.shared;
    if (!shared) return;
    try {
      const result = await api.boards.complete({ operationId: crypto.randomUUID(), source: { workflow: shared.workflow }, expectedRevision: shared.revision, item: item.id, value });
      if (result?.completionPending) flash('Your part will be recorded once an administrator’s device confirms your place in the group. Mark it again then.');
    } catch (e) { flash(plainError(e)); }
    await refresh();
  }

  async function remove(c) {
    try { await api.courses.remove(c.id); flash(`Removed ${c.title}`); load(); } catch (e) { flash(plainError(e)); }
  }

  function drawHead() {
    bookmarkTarget = current ? { path: bookmarkKey(current.shared ? 'shared-course' : 'course', current.shared?.workflow || current.course.id), title: current.course.title } : null;
    bookmark.hidden = !bookmarkTarget; bookmark.refreshBookmark();
    back.hidden = !current;
    write.hidden = !!current;
    // On a course the header stays Curriculum, back to the library; the course names itself below.
    if (current) sub.textContent = current.shared ? `Shared · ${current.shared.groupName || 'Whole vault'}` : 'Your course';
    onTitle?.(current ? current.course.title : '');
  }

  back.addEventListener('click', () => close());
  write.addEventListener('click', () => wizard.open('course'));
  section.classList.add('is-press');
  drawHead();

  return {
    load,
    /** Something shared changed: a course arrived, or someone marked their part. */
    changed() { load(); refresh(); },
    /** Escape: out of a course to the library; false at the library, so the destination closes. */
    back() { if (current) { close(); return true; } return false; },
    open,
    /** For the progress page: the course open here, if any. */
    get current() { return current; },
    get courses() { return lists; },
  };
}
