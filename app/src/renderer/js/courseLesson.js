/*
 * A lesson, one step at a time: a few paragraphs, a figure to work with, a quick check, the
 * source's own words — the way Brilliant and Khan Academy pace a lesson, so reading and doing
 * alternate and nothing scrolls away. A segmented bar shows the steps; one button moves on
 * (Enter), and a check must be answered (or its answer shown) before it lets you past.
 *
 * Where a learner is in a lesson is kept as they go, so a lesson closed halfway reopens there.
 */

import { el, gicon, iconButton, motion, plainError, SPRING } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { figureCard } from './courseFigures.js';
import { courseQuestion, feedback } from './courseQuestion.js';
import { courseVisual, stopVisuals } from './courseVisual.js';
import { readingPage } from './courseReference.js';
import { itemLabel } from './courseFormat.js';

export function courseLesson(host, { api, pushEscape, onFinished, onClose }) {
  const root = el('section', 'cl');
  root.hidden = true;
  host.appendChild(root);
  let release = null;
  let shown = 0; // which opening is on screen, so a close's fade cannot hide a later opening
  let s = null; // { course, unit, item, i, number, live, answered }

  function open(course, unit, item, from = 0) {
    s = { course, unit, item, i: Math.min(from, (item.steps?.length || 1) - 1), answered: new Set(), tried: new Set(), right: 0, checks: 0 };
    shown += 1;
    root.hidden = false;
    root.classList.toggle('is-reading', item.kind === 'reading');
    release?.();
    release = pushEscape(close);
    frame();
    if (item.kind === 'reading') {
      const { page, heading } = readingPage(item, unit.glossary);
      stage.append(page);
      heading.focus({ preventScroll: true });
      go('Mark as read', finish);
    } else show(1);
    motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  }
  function close() {
    stopVisuals(root);
    s?.live?.stop();
    release?.(); release = null;
    const closing = shown;
    motion(root, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], { duration: 160, easing: 'ease-in' })
      .then(() => { if (closing === shown) { root.hidden = true; root.replaceChildren(); } });
    onClose?.();
  }

  let bar, stage, count, primary;
  function frame() {
    stopVisuals(root);
    const head = el('header', 'cl-head');
    const reading = s.item.kind === 'reading';
    const x = reading ? iconButton('back', 'Back to course', 'g-secondary cr-back', 'Course')
      : iconButton('close', 'Close the lesson', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'cl-titles');
    if (reading) titles.append(el('span', 'cr-course-title', s.course.title), el('span', 'cr-unit-title', s.unit.title));
    else titles.append(el('span', 'cl-kicker', `${s.unit.title} · ${itemLabel(s.item.kind)}`), el('h2', 'cl-title', s.item.title));
    bar = el('div', 'cl-bar');
    for (const _ of s.item.steps || []) bar.appendChild(el('span', 'cl-seg'));
    head.append(x, titles);
    if (s.item.steps) head.appendChild(bar);
    stage = el('div', 'cl-stage');
    const foot = el('footer', 'cl-foot');
    count = el('span', 'cl-count');
    primary = el('button', 'g-primary cl-go');
    primary.type = 'button';
    primary.addEventListener('click', () => primary.onGo?.());
    foot.append(count, el('span', 'g-spacer'), primary);
    root.replaceChildren(head, stage, foot);
  }

  /** The figure number a step's figure takes: figures are counted through the lesson. */
  const figureNumber = (index) => s.item.steps.slice(0, index).filter((st) => st.type === 'figure' || st.question?.figure).length + 1;

  function show(direction) {
    stopVisuals(root);
    s.live?.stop();
    s.live = null;
    const step = s.item.steps[s.i];
    [...bar.children].forEach((seg, n) => { seg.classList.toggle('is-done', n < s.i); seg.classList.toggle('is-here', n === s.i); });
    count.textContent = `${s.i + 1} of ${s.item.steps.length}`;
    const card = el('article', `cl-card is-${step.type}`);
    if (step.type === 'read') card.appendChild(prose(step.body, 'cl-prose'));
    if (step.type === 'visual') card.appendChild(courseVisual(step.visual));
    if (step.type === 'quote') {
      const q = el('blockquote', 'cl-quote');
      q.append(prose(step.text, 'cl-quote-text'));
      if (step.source) q.appendChild(el('cite', 'cl-cite', step.source));
      card.appendChild(q);
    }
    if (step.type === 'figure') {
      if (step.task) { const t = el('p', 'cl-task'); t.append(el('span', 'cl-task-k', 'Try it'), el('span', null, step.task)); card.appendChild(t); }
      s.live = figureCard(step.figure, { number: figureNumber(s.i), task: step.task });
      card.appendChild(s.live.el);
      if (step.body) card.appendChild(prose(step.body, 'cl-prose is-after'));
    }
    if (step.type === 'check') checkStep(card, step.question);
    else go(s.i === s.item.steps.length - 1 ? 'Finish' : 'Continue', next);
    stage.replaceChildren(card);
    stage.scrollTop = 0;
    motion(card, [{ opacity: 0, transform: `translateX(${direction * 28}px)` }, { opacity: 1, transform: 'none' }], { duration: 340 });
  }

  function go(label, fn, enabled = true) {
    primary.textContent = label;
    primary.disabled = !enabled;
    primary.onGo = fn;
  }

  function checkStep(card, q) {
    card.appendChild(el('span', 'cl-check-k', 'Quick check'));
    const widget = courseQuestion(q, { figure: figureNumber(s.i), onInput: () => { if (!busy) go('Check', check, widget.ready()); } });
    s.live = widget;
    card.appendChild(widget.el);
    const slot = el('div', 'cl-feedback-slot');
    card.appendChild(slot);
    let busy = false;
    const done = s.answered.has(s.i);
    async function check() {
      busy = true;
      go('Checking…', null, false);
      try {
        const result = await api.courses.check(s.course.id, q.id, widget.value());
        // Only the first try at each check counts toward “right first time”.
        if (!s.tried.has(s.i)) { s.tried.add(s.i); s.checks += 1; if (result.correct) s.right += 1; }
        widget.lock();
        const box = feedback(result, { retry: () => { widget.unlock(); slot.replaceChildren(); busy = false; go('Check', check, widget.ready()); widget.focus(); } });
        box.addEventListener('revealed', () => { s.answered.add(s.i); go(last() ? 'Finish' : 'Continue', next); });
        slot.replaceChildren(box);
        box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        motion(box, [{ opacity: 0, transform: 'translateY(8px) scale(0.98)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: SPRING });
        if (result.correct) { s.answered.add(s.i); go(last() ? 'Finish' : 'Continue', next); }
        else go('Check', null, false);
      } catch (e) { slot.replaceChildren(el('p', 'gw-error', plainError(e))); busy = false; go('Check', check, widget.ready()); }
    }
    if (done) go(last() ? 'Finish' : 'Continue', next);
    else go('Check', check, widget.ready());
    requestAnimationFrame(() => widget.focus());
  }

  const last = () => s.i === s.item.steps.length - 1;

  async function next() {
    if (last()) return finish();
    s.i += 1;
    api.courses.step(s.course.id, s.item.id, s.i).catch(() => {});
    show(1);
  }

  async function finish() {
    go('Saving…', null, false);
    let progress = null;
    const reading = s.item.kind === 'reading';
    try { progress = await api.courses.step(s.course.id, s.item.id, s.i, true); } catch (e) { go(reading ? 'Mark as read' : 'Finish', finish); count.textContent = plainError(e); return; }
    s.live?.stop();
    stopVisuals(root);
    [...bar.children].forEach((seg) => { seg.classList.add('is-done'); seg.classList.remove('is-here'); });
    const card = el('article', 'cl-card cl-done');
    const medal = el('div', 'cl-medal');
    medal.appendChild(gicon('check'));
    const heading = el(reading ? 'h2' : 'h3', 'cl-done-title', reading ? 'Reading complete' : 'Lesson complete');
    card.append(medal, heading, el('p', 'cl-done-text', s.checks
      ? `${s.right} of ${s.checks} checks right first time.` : `${s.item.title} is done.`));
    stage.replaceChildren(card);
    if (reading) {
      stage.scrollTop = 0;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    motion(medal, [{ transform: 'scale(0.4)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, easing: SPRING });
    const after = onFinished?.(progress);
    if (after?.next) go(`Next: ${after.next.title}`, () => after.open(after.next));
    else go('Back to the course', close);
    count.textContent = '';
  }

  root.addEventListener('keydown', (e) => {
    if (s?.item.kind === 'reading') return;
    if (e.key === 'Enter' && !e.shiftKey && !primary.disabled && !e.target.closest('button')) { e.preventDefault(); primary.click(); return; }
    if (!e.target.closest('input') && s?.live?.key?.(e)) e.preventDefault();
  });

  return { open, close, get isOpen() { return !root.hidden; } };
}
