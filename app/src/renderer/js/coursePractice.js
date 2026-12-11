/*
 * A practice set: one question at a time with dots to move between them, nothing marked until the
 * whole set is handed in, then the score against the course's pass mark and every question with
 * the answer given, the right one and why. Passing finishes the set and opens what comes after it;
 * a set can be taken again as often as wanted, and every attempt is kept.
 */

import { el, gicon, iconButton, ring, motion, countUp, plainError, SPRING } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { courseQuestion } from './courseQuestion.js';

export function coursePractice(host, { api, pushEscape, onFinished, onClose }) {
  const root = el('section', 'cl cp');
  root.hidden = true;
  host.appendChild(root);
  let release = null;
  let shown = 0; // which opening is on screen, so a close's fade cannot hide a later opening
  let s = null;

  function open(course, unit, item) {
    s = { course, unit, item, i: 0, answers: {}, widget: null };
    shown += 1;
    root.hidden = false;
    release?.();
    release = pushEscape(close);
    take();
    motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  }
  function close() {
    s?.widget?.stop();
    release?.(); release = null;
    const closing = shown;
    motion(root, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], { duration: 160, easing: 'ease-in' })
      .then(() => { if (closing === shown) { root.hidden = true; root.replaceChildren(); } });
    onClose?.();
  }

  function head(kicker) {
    const h = el('header', 'cl-head');
    const x = iconButton('close', 'Close', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'cl-titles');
    titles.append(el('span', 'cl-kicker', kicker), el('h2', 'cl-title', s.item.title));
    h.append(x, titles);
    return h;
  }

  function take() {
    const qs = s.item.questions;
    const h = head(`${s.unit.title} · Practice`);
    const bar = el('div', 'cl-bar');
    qs.forEach(() => bar.appendChild(el('span', 'cl-seg')));
    h.appendChild(bar);
    const stage = el('div', 'cl-stage');
    const foot = el('footer', 'cl-foot');
    const back = el('button', 'g-secondary', 'Back');
    back.type = 'button';
    const dots = el('div', 'gq-dots');
    const go = el('button', 'g-primary cl-go');
    go.type = 'button';
    foot.append(back, dots, go);
    root.replaceChildren(h, stage, foot);

    const keep = () => { if (s.widget) s.answers[qs[s.i].id] = s.widget.value(); };
    const answered = (q) => q.type === 'set' ? q.id in s.answers : String(s.answers[q.id] ?? '').trim() !== '';
    function show(direction = 1) {
      s.widget?.stop();
      const q = qs[s.i];
      const card = el('article', 'cl-card');
      card.appendChild(el('span', 'cl-check-k', `Question ${s.i + 1} of ${qs.length}`));
      // A figure moved earlier in this attempt comes back as it was left.
      const shownQ = q.type === 'set' && s.answers[q.id] ? { ...q, at: { ...q.at, ...s.answers[q.id] } } : q;
      s.widget = courseQuestion(shownQ, { figure: s.i + 1, answer: q.type === 'set' ? undefined : s.answers[q.id], onInput: () => { keep(); draw(); } });
      card.appendChild(s.widget.el);
      stage.replaceChildren(card);
      stage.scrollTop = 0;
      motion(card, [{ opacity: 0, transform: `translateX(${direction * 28}px)` }, { opacity: 1, transform: 'none' }], { duration: 320 });
      requestAnimationFrame(() => s.widget.focus());
      draw();
    }
    function draw() {
      [...bar.children].forEach((seg, n) => { seg.classList.toggle('is-done', answered(qs[n])); seg.classList.toggle('is-here', n === s.i); });
      dots.replaceChildren(...qs.map((q, n) => {
        const d = el('button', `gq-dot${answered(q) ? ' is-answered' : ''}${n === s.i ? ' is-here' : ''}`);
        d.type = 'button';
        d.title = `Question ${n + 1}`;
        d.addEventListener('click', () => { keep(); const dir = n > s.i ? 1 : -1; s.i = n; show(dir); });
        return d;
      }));
      back.disabled = s.i === 0;
      const lastOne = s.i === qs.length - 1;
      go.textContent = lastOne ? 'Hand in' : 'Next';
      go.disabled = false;
    }
    back.onclick = () => { keep(); s.i -= 1; show(-1); };
    go.onclick = async () => {
      keep();
      if (s.i < qs.length - 1) { s.i += 1; show(1); return; }
      go.disabled = true;
      go.textContent = 'Marking…';
      try { review(await api.courses.submit(s.course.id, s.item.id, s.answers)); }
      catch (e) { go.disabled = false; go.textContent = 'Hand in'; dots.replaceChildren(el('span', 'gw-error', plainError(e))); }
    };
    root.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); go.click(); return; }
      if (!e.target.closest('input') && s.widget?.key(e)) e.preventDefault();
    };
    show();
  }

  function review({ attempt, progress, passMark }) {
    s.widget?.stop();
    root.onkeydown = null;
    const h = head(attempt.pass ? 'Passed' : 'Not passed yet');
    const stage = el('div', 'cl-stage');
    const card = el('article', 'cl-card cp-review');
    const top = el('div', `cp-score ${attempt.pass ? 'is-pass' : 'is-fail'}`);
    const share = attempt.score / attempt.total;
    const r = ring(0, 96, 6, 'cp-ring');
    const num = el('strong', 'cp-num', '0');
    const fig = el('div', 'cp-fig');
    fig.append(r, num);
    const words = el('div', 'cp-words');
    words.append(el('h3', null, attempt.pass ? 'Set passed' : 'Not quite there'),
      el('p', null, `${attempt.score} of ${attempt.total} right — the pass mark is ${passMark}%.`));
    top.append(fig, words);
    card.appendChild(top);
    requestAnimationFrame(() => { r.setArc(share); countUp(num, attempt.score); });
    s.item.questions.forEach((q, n) => {
      const res = attempt.results[q.id];
      const row = el('section', `cp-item ${res.correct ? 'is-right' : 'is-wrong'}`);
      const mark = el('span', 'cp-mark');
      mark.appendChild(gicon(res.correct ? 'check' : 'cross'));
      const body = el('div', 'cp-body');
      body.append(prose(q.prompt, 'cp-prompt'));
      const given = s.answers[q.id];
      if (q.type === 'choice') body.appendChild(prose(`You: ${q.choices[given] ?? '—'}`, 'cp-given'));
      else {
        const said = q.type === 'set' ? 'the sliders as you left them' : given;
        body.appendChild(el('p', 'cp-given', `You: ${said ?? '—'}${q.unit && q.type !== 'set' && said ? ` ${q.unit}` : ''}`));
      }
      if (!res.correct) body.appendChild(prose(`Answer: ${res.shown}`, 'cq-right'));
      if (res.explanation) body.appendChild(prose(res.explanation, 'cq-explain'));
      row.append(el('span', 'cp-n', String(n + 1)), mark, body);
      card.appendChild(row);
    });
    stage.appendChild(card);
    const foot = el('footer', 'cl-foot');
    const again = el('button', 'g-secondary', 'Take it again');
    again.type = 'button';
    again.addEventListener('click', () => { s.answers = {}; s.i = 0; take(); });
    foot.append(again, el('span', 'g-spacer'));
    const after = attempt.pass ? onFinished?.(progress) : null;
    const go = el('button', 'g-primary cl-go', after?.next ? `Next: ${after.next.title}` : 'Back to the course');
    go.type = 'button';
    go.addEventListener('click', () => (after?.next ? after.open(after.next) : close()));
    foot.appendChild(go);
    root.replaceChildren(h, stage, foot);
    motion(top, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: SPRING });
  }

  return { open, close, get isOpen() { return !root.hidden; } };
}
