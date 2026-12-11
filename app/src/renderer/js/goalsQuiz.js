/*
 * Taking a problem set, and looking back at an attempt.
 *
 * One question at a time on a card, sliding to the next; choices by click or by number key,
 * numbers and short answers typed. Nothing is graded until the whole set is submitted, and the
 * key is not on this page until then (goals/store.js keeps it in the main process).
 *
 * The review shows the score against the pass mark, then each question with the answer given,
 * the right one, why, and the words from the sources that support it. A question whose key looks
 * wrong can be disputed: it leaves the score, which can turn a fail into a pass.
 */

import katex from 'katex';
import { el, gicon, iconButton, ring, motion, countUp, plainError, SPRING } from './goalsKit.js';
import { pointsFor } from './goalsModel.js';

const LETTERS = 'ABCDEF';

/** Question text: paragraphs, `code`, **bold**, and maths in $…$ or $$…$$ — no HTML strings. */
export function prose(text, className = 'gq-prose') {
  const box = el('div', className);
  const parts = String(text || '').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]+`|\*\*[^*\n]+\*\*|\n{2,})/);
  let paragraph;
  for (const [index, part] of parts.entries()) {
    if (!part || (!paragraph && !part.trim())) continue;
    const token = index % 2 === 1;
    if (token && part.startsWith('\n')) { paragraph = null; continue; }
    const display = token && part.startsWith('$$');
    let node;
    if (token && part.startsWith('$')) {
      node = el(display ? 'div' : 'span', display ? 'gq-math is-display' : 'gq-math');
      const fence = display ? 2 : 1;
      try { katex.render(part.slice(fence, -fence), node, { displayMode: display, throwOnError: false }); } catch { node.textContent = part; }
    } else if (token && part.startsWith('`')) node = el('code', null, part.slice(1, -1));
    else if (token && part.startsWith('**')) node = el('strong', null, part.slice(2, -2));
    else node = document.createTextNode(part);
    if (display) {
      box.appendChild(node);
      paragraph = null;
    } else {
      if (!paragraph) { paragraph = el('p'); box.appendChild(paragraph); }
      paragraph.appendChild(node);
    }
  }
  return box;
}

export function goalsQuiz(host, deps) {
  const root = el('section', 'gq');
  root.hidden = true;
  host.appendChild(root);
  let release = null;
  let shown = 0;

  function open() {
    shown += 1;
    root.hidden = false;
    release?.();
    release = deps.pushEscape(close);
    motion(root, [{ opacity: 0, transform: 'translateY(14px) scale(0.99)' }, { opacity: 1, transform: 'none' }], { duration: 320 });
  }
  function close() {
    release?.(); release = null;
    const closing = shown;
    motion(root, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], { duration: 160, easing: 'ease-in' })
      .then(() => { if (closing === shown) { root.hidden = true; root.replaceChildren(); } });
    deps.onClose?.();
  }

  function frame(node, subtitle) {
    const head = el('header', 'gq-head');
    const x = iconButton('close', 'Close', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'gq-titles');
    titles.append(el('span', 'gq-kicker', subtitle), el('h2', 'gq-title', node.title));
    head.append(x, titles);
    return head;
  }

  function take(plan, node) {
    const problems = node.set.problems;
    const answers = {};
    let i = 0;
    const head = frame(node, 'Problem set');
    const bar = el('div', 'gq-bar');
    const fill = el('span', 'gq-bar-fill');
    bar.appendChild(fill);
    const count = el('span', 'gq-count');
    head.append(count);
    const stage = el('div', 'gq-stage');
    const foot = el('footer', 'gq-foot');
    const back = el('button', 'g-link', 'Back');
    back.type = 'button';
    const dots = el('div', 'gq-dots');
    const next = el('button', 'g-primary');
    next.type = 'button';
    const status = el('span', 'gq-status');
    foot.append(back, dots, status, next);
    root.replaceChildren(head, bar, stage, foot);
    open();

    function card(dir) {
      const p = problems[i];
      const c = el('article', 'gq-card');
      c.appendChild(el('span', 'gq-q', `Question ${i + 1}`));
      c.appendChild(prose(p.prompt));
      if (p.type === 'choice') {
        const list = el('div', 'gq-choices');
        list.setAttribute('role', 'radiogroup');
        p.choices.forEach((choice, k) => {
          const b = el('button', `gq-choice${answers[p.id] === String(k) ? ' is-on' : ''}`);
          b.type = 'button';
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', String(answers[p.id] === String(k)));
          b.append(el('span', 'gq-letter', LETTERS[k]), prose(choice, 'gq-choice-text'));
          b.addEventListener('click', () => {
            answers[p.id] = String(k);
            for (const other of list.children) { other.classList.toggle('is-on', other === b); other.setAttribute('aria-checked', String(other === b)); }
            sync();
          });
          list.appendChild(b);
        });
        c.appendChild(list);
      } else {
        const input = el(p.type === 'short' ? 'textarea' : 'input', 'gq-answer');
        if (p.type === 'numeric') { input.inputMode = 'decimal'; input.placeholder = 'A number, like 12.5 or 3/4'; } else { input.rows = 4; input.placeholder = 'Your answer, in your own words'; }
        input.value = answers[p.id] || '';
        input.addEventListener('input', () => { answers[p.id] = input.value; sync(); });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (p.type === 'numeric' || e.metaKey || e.ctrlKey)) { e.preventDefault(); next.click(); } });
        c.appendChild(input);
        requestAnimationFrame(() => input.focus());
      }
      stage.replaceChildren(c);
      if (dir) motion(c, [{ opacity: 0, transform: `translateX(${dir * 40}px)` }, { opacity: 1, transform: 'none' }], { duration: 300 });
      sync();
    }

    function sync() {
      const done = problems.filter((p) => String(answers[p.id] ?? '').trim()).length;
      fill.style.width = `${(done / problems.length) * 100}%`;
      count.textContent = `${i + 1} of ${problems.length}`;
      back.disabled = i === 0;
      const last = i === problems.length - 1;
      next.textContent = last ? (done < problems.length ? `Submit · ${problems.length - done} unanswered` : 'Submit') : 'Next';
      dots.replaceChildren(...problems.map((p, k) => {
        const dot = el('button', `gq-dot${k === i ? ' is-here' : ''}${String(answers[p.id] ?? '').trim() ? ' is-answered' : ''}`);
        dot.type = 'button';
        dot.title = `Question ${k + 1}`;
        dot.addEventListener('click', () => { if (k !== i) { const dir = Math.sign(k - i); i = k; card(dir); } });
        return dot;
      }));
    }

    back.addEventListener('click', () => { if (i > 0) { i -= 1; card(-1); } });
    next.addEventListener('click', async () => {
      if (i < problems.length - 1) { i += 1; card(1); return; }
      next.disabled = true;
      status.textContent = 'Grading…';
      try {
        const result = await deps.submit(plan.id, node.id, answers);
        deps.onGraded(result.plan, node.id);
        review(result.plan, findNode(result.plan, node.id), result.attempt, true);
      } catch (e) {
        status.textContent = plainError(e);
        next.disabled = false;
      }
    });
    root.onkeydown = (e) => {
      const p = problems[i];
      if (p?.type === 'choice' && /^[1-6]$/.test(e.key) && !e.target.closest('input, textarea')) {
        stage.querySelectorAll('.gq-choice')[Number(e.key) - 1]?.click();
      }
    };
    card(0);
  }

  function review(plan, node, attempt, fresh = false) {
    if (root.hidden) open();
    root.onkeydown = null;
    const head = frame(node, fresh ? 'Result' : `Attempt of ${new Date(attempt.at).toLocaleDateString()}`);
    const body = el('div', 'gq-review');
    const summary = el('div', `gq-summary ${attempt.pass ? 'is-pass' : 'is-fail'}`);
    const r = ring(fresh ? 0 : attempt.score / Math.max(1, attempt.total), 96, 5, 'gq-ring');
    const figure = el('div', 'gq-figure');
    const score = el('span', 'gq-score', '0');
    figure.append(r, score, el('span', 'gq-outof', `of ${attempt.total}`));
    const words = el('div', 'gq-words');
    words.appendChild(el('strong', 'gq-verdict', attempt.pass ? 'Passed' : 'Not passed'));
    words.appendChild(el('span', 'gd-hint', attempt.pass
      ? (node.attempts.length > 1 ? 'Passed on a retake — every attempt stays on record.' : 'The goal is done.')
      : `The pass mark is ${plan.passMark}%. The goal is marked failed; retake it with a fresh set from the goal.`));
    if (plan.points && attempt.pass) words.appendChild(el('span', 'gq-points', `+${pointsFor(node)} points`));
    if (attempt.disputes.length) words.appendChild(el('span', 'gd-hint', `${attempt.disputes.length} disputed question${attempt.disputes.length === 1 ? '' : 's'} left out of the score.`));
    summary.append(figure, words);
    body.appendChild(summary);

    attempt.problems.forEach((p, k) => body.appendChild(item(plan, node, attempt, p, k)));
    const done = el('button', 'g-primary gq-back', 'Back to the map');
    done.type = 'button';
    done.addEventListener('click', close);
    body.appendChild(done);
    root.replaceChildren(head, body);
    if (fresh) {
      countUp(score, attempt.score);
      requestAnimationFrame(() => r.setArc(attempt.score / Math.max(1, attempt.total)));
      if (!attempt.pass) summary.classList.add('gm-shake');
      motion(summary, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: SPRING });
    } else score.textContent = String(attempt.score);
  }

  function item(plan, node, attempt, p, k) {
    const res = attempt.results[p.id] || {};
    const disputed = attempt.disputes.includes(p.id);
    const box = el('article', `gq-item ${disputed ? 'is-disputed' : res.correct ? 'is-right' : 'is-wrong'}`);
    const top = el('div', 'gq-item-head');
    top.append(gicon(disputed ? 'question' : res.correct ? 'check' : 'cross'), el('span', 'gq-q', `Question ${k + 1}`));
    box.append(top, prose(p.prompt));
    const given = attempt.answers[p.id];
    const shown = (v) => (p.type === 'choice' ? (v === '' || v == null ? '—' : `${LETTERS[Number(v)]}. ${p.choices[Number(v)]}`) : String(v ?? '').trim() || '—');
    const rows = el('dl', 'gq-facts');
    rows.append(el('dt', null, 'Your answer'), el('dd', null, shown(given)));
    if (!res.correct) rows.append(el('dt', null, p.type === 'short' ? 'A good answer' : 'Answer'), el('dd', null, p.type === 'choice' ? shown(String(p.answer)) : String(p.answer)));
    box.appendChild(rows);
    if (res.feedback) box.appendChild(el('p', 'gq-feedback', res.feedback));
    if (p.explanation) box.appendChild(prose(p.explanation, 'gq-explain'));
    if (p.source_quote) box.appendChild(el('blockquote', 'gq-quote', p.source_quote));
    if (!res.correct && !disputed) {
      const dispute = el('button', 'g-link', 'This key looks wrong — dispute it');
      dispute.type = 'button';
      dispute.addEventListener('click', async () => {
        dispute.disabled = true;
        try {
          const result = await deps.dispute(plan.id, node.id, attempt.id, p.id);
          deps.onGraded(result.plan, node.id);
          review(result.plan, findNode(result.plan, node.id), result.attempt);
        } catch (e) { dispute.textContent = plainError(e); }
      });
      box.appendChild(dispute);
    } else if (disputed) box.appendChild(el('span', 'gd-hint', 'Disputed: left out of the score.'));
    return box;
  }

  return { take, review, close, get open() { return !root.hidden; } };
}

function findNode(plan, id) {
  const stack = [...plan.children];
  while (stack.length) { const n = stack.shift(); if (n.id === id) return n; stack.push(...(n.children || [])); }
  return null;
}
