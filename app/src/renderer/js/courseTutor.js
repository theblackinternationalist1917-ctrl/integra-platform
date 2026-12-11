/*
 * A lesson AI teaches, on its own screen: the tutor's turns down a reading column, each check where
 * it is asked, and a line at the bottom to ask a question of your own. Integra chooses each move
 * and marks each check (main/curricula/learning.js); the AI only words the turns, and says so under
 * each one. Without AI the lesson still runs, in the lesson's own words.
 *
 * Before checking an answer you say whether you are sure, and may say why: an unsure answer, or one
 * after a hint, is kept as practice rather than as having shown the idea.
 */

import { el, gicon, iconButton, motion, plainError } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { courseQuestion } from './courseQuestion.js';
import { courseVisual } from './courseVisual.js';
import { figureCard } from './courseFigures.js';

export function courseTutor(host, { api, pushEscape, onFinished, onClose }) {
  const root = el('section', 'cl ct-lesson');
  root.hidden = true;
  host.appendChild(root);
  let release = null, s = null;

  async function open(where, course, unit, item) {
    s = { where, course, unit, item, widget: null, busy: false };
    root.hidden = false;
    release?.(); release = pushEscape(close);
    frame();
    motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
    await send({ type: 'open' });
  }
  function close() {
    s?.widget?.stop?.();
    for (const f of s?.figures || []) f.stop?.();
    release?.(); release = null;
    root.hidden = true; root.replaceChildren();
    onClose?.();
  }

  let stage, column, bar, ask, askInput, count;
  function frame() {
    const head = el('header', 'cl-head');
    const x = iconButton('close', 'Close the lesson', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'cl-titles');
    titles.append(el('span', 'cl-kicker', `${s.unit.title} · Taught by AI`), el('h2', 'cl-title', s.item.title));
    bar = el('div', 'cl-bar');
    s.item.ideas.forEach(() => bar.appendChild(el('span', 'cl-seg')));
    head.append(x, titles, bar);
    stage = el('div', 'cl-stage');
    column = el('div', 'cl-card ct-column');
    stage.appendChild(column);
    const foot = el('footer', 'cl-foot ct-foot');
    askInput = el('input', 'gw-input ct-ask');
    askInput.placeholder = 'Ask about this lesson…';
    askInput.maxLength = 1000;
    ask = el('button', 'g-secondary', 'Ask');
    ask.type = 'button';
    count = el('span', 'cl-count');
    ask.addEventListener('click', () => { if (askInput.value.trim()) send({ type: 'ask', text: askInput.value.trim() }).then(() => { askInput.value = ''; }); });
    askInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ask.click(); } });
    foot.append(askInput, ask, count);
    root.replaceChildren(head, stage, foot);
  }

  async function send(input) {
    if (s.busy) return;
    s.busy = true; ask.disabled = true; count.textContent = input.type === 'answer' ? 'Checking…' : 'Writing…';
    try { draw(await api.learning.lesson(s.where, s.item.id, input)); count.textContent = ''; }
    catch (e) { count.textContent = plainError(e); }
    finally { if (s) { s.busy = false; ask.disabled = false; } }
  }

  function by(turn) {
    return el('span', 'ct-by', turn.by ? `Written by ${turn.by}` : 'From the lesson');
  }

  function draw(session) {
    s.widget?.stop?.(); s.widget = null;
    for (const f of s.figures || []) f.stop?.();
    s.figures = [];
    [...bar.children].forEach((seg, n) => { seg.classList.toggle('is-done', n < session.idea); seg.classList.toggle('is-here', n === session.idea && !session.done); });
    const nodes = [];
    // The check waiting for an answer is the last one asked, whatever was said after it (a hint, a question).
    const waiting = session.awaiting ? session.turns.map((t) => t.role).lastIndexOf('check') : -1;
    session.turns.forEach((t, n) => {
      if (t.role === 'tutor') {
        const box = el('div', `ct-turn is-${t.move}`);
        if (t.move === 'hint') box.appendChild(el('span', 'ct-label', 'Hint'));
        box.append(prose(t.text, 'cl-prose'), by(t));
        nodes.push(box);
      } else if (t.role === 'learner' && t.kind === 'ask') nodes.push(el('p', 'ct-mine', t.text));
      else if (t.role === 'learner' && t.kind === 'answer') {
        const box = el('div', `ct-answer ${t.correct ? 'is-right' : 'is-wrong'}`);
        box.append(gicon(t.correct ? 'check' : 'cross'), prose(`${t.correct ? 'Right' : 'Not quite'}${t.sure ? '' : ' · you were unsure'}${t.correct ? '' : ` — the answer is ${t.shown}`}`, 'ct-answer-text'));
        nodes.push(box);
      } else if (t.role === 'check') nodes.push(check(t, n === waiting));
    });
    if (session.done) {
      const end = el('div', 'cl-done ct-done');
      end.append(el('div', 'cl-medal'), el('h3', 'cl-done-title', 'Lesson complete'));
      end.firstChild.appendChild(gicon('check'));
      const back = el('button', 'g-primary cl-go', 'Back to the course');
      back.type = 'button'; back.addEventListener('click', close);
      end.appendChild(back);
      nodes.push(end);
      onFinished?.();
    }
    column.replaceChildren(...nodes);
    for (const media of mediaFor(session)) column.insertBefore(media.node, column.children[media.at] || null);
    stage.scrollTop = stage.scrollHeight;
  }

  /** Figures, visuals and quotes go after the first teaching turn of their idea. */
  function mediaFor(session) {
    const out = [];
    let idea = 0, at = 0;
    for (const t of session.turns) {
      at += 1;
      if (t.role === 'tutor' && t.move === 'teach') {
        for (const m of s.item.ideas[idea]?.media || []) {
          const node = el('div', 'ct-media');
          if (m.type === 'visual') node.appendChild(courseVisual(m.visual));
          if (m.type === 'quote') { const q = el('blockquote', 'cl-quote'); q.append(prose(m.text, 'cl-quote-text')); if (m.source) q.appendChild(el('cite', 'cl-cite', m.source)); node.appendChild(q); }
          if (m.type === 'figure') { const card = figureCard(m.figure, { number: s.figures.length + 1, task: m.task }); s.figures.push(card); node.appendChild(card.el); if (m.body) node.appendChild(prose(m.body, 'cl-prose is-after')); }
          out.push({ node, at: at + out.length });
        }
        idea += 1;
      }
    }
    return out;
  }

  function check(turn, live) {
    const card = el('div', 'ct-check');
    card.appendChild(el('span', 'cl-check-k', turn.assisted ? 'Check · after help' : 'Check'));
    const widget = courseQuestion(turn.question, { onInput: () => { go.disabled = !widget.ready(); } });
    card.appendChild(widget.el);
    if (!live) { widget.lock(); card.classList.add('is-past'); return card; }
    s.widget = widget;
    const sure = el('div', 'ct-sure');
    sure.setAttribute('role', 'radiogroup');
    let isSure = true;
    for (const [value, label] of [[true, 'I’m sure'], [false, 'Not sure']]) {
      const b = el('button', `ct-pill${value ? ' is-on' : ''}`, label);
      b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(value));
      b.addEventListener('click', () => { isSure = value; for (const o of sure.children) { const on = o === b; o.classList.toggle('is-on', on); o.setAttribute('aria-checked', String(on)); } });
      sure.appendChild(b);
    }
    const reasoning = el('textarea', 'gw-input ct-reason');
    reasoning.rows = 2; reasoning.maxLength = 1000; reasoning.placeholder = 'Why? (optional)';
    const row = el('div', 'ct-actions');
    const hint = el('button', 'g-secondary', 'Hint');
    hint.type = 'button';
    hint.addEventListener('click', () => send({ type: 'hint' }));
    const go = el('button', 'g-primary', 'Check');
    go.type = 'button'; go.disabled = !widget.ready();
    go.addEventListener('click', () => send({ type: 'answer', response: widget.value(), sure: isSure, reasoning: reasoning.value.trim() }));
    row.append(sure, el('span', 'g-spacer'), hint, go);
    card.append(reasoning, row);
    requestAnimationFrame(() => widget.focus());
    return card;
  }

  return { open, close, get isOpen() { return !root.hidden; } };
}
