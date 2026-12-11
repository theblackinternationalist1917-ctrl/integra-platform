/*
 * One question, as a lesson's check or a practice item: choice tiles, a number with its unit, a
 * figure to read a value off (set where the question says, the asked value withheld from its
 * readout), or a figure to move until something holds. The answer is sent to the main process to
 * be marked; nothing here knows the key.
 */

import { el, gicon } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { figureCard } from './courseFigures.js';
import { hiddenReadouts } from './courseAssessment.js';

const LETTERS = 'ABCDEF';

/** `{ el, value(), ready(), lock(), stop() }`; `onInput()` when the answer changes. */
export function courseQuestion(q, { figure = 1, onInput = () => {}, answer } = {}) {
  const root = el('div', `cq is-${q.type}`);
  root.appendChild(prose(q.prompt, 'cq-prompt'));
  let card = null;
  if (q.figure) {
    const locked = q.type !== 'set';
    card = figureCard(q.figure, { number: figure, at: q.at || {}, hide: hiddenReadouts(q), locked,
      task: q.type === 'set' ? q.prompt : '', onChange: () => onInput() });
    root.appendChild(card.el);
  }
  let value = answer ?? '';
  let disabled = false;

  if (q.type === 'choice') {
    const list = el('div', 'cq-choices');
    list.setAttribute('role', 'radiogroup');
    q.choices.forEach((text, i) => {
      const b = el('button', `cq-choice${String(value) === String(i) ? ' is-on' : ''}`);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(String(value) === String(i)));
      b.append(el('span', 'cq-letter', LETTERS[i]), prose(text, 'cq-choice-text'));
      b.addEventListener('click', () => {
        if (disabled) return;
        value = i;
        for (const o of list.children) { const on = o === b; o.classList.toggle('is-on', on); o.setAttribute('aria-checked', String(on)); }
        onInput();
      });
      list.appendChild(b);
    });
    root.appendChild(list);
    root.choose = (i) => list.children[i]?.click();
  } else if (q.type === 'numeric' || q.type === 'read') {
    const row = el('label', 'cq-number');
    const input = el('input', 'cq-input');
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    input.placeholder = 'Your answer';
    input.value = value;
    input.setAttribute('aria-label', 'Your answer');
    input.addEventListener('input', () => { value = input.value; onInput(); });
    row.appendChild(input);
    if (q.unit) row.appendChild(el('span', 'cq-unit', q.unit));
    root.appendChild(row);
    root.focusInput = () => input.focus();
    root.lockInput = () => { input.readOnly = true; };
  } else if (q.type === 'set') {
    const hint = el('p', 'cq-hint');
    hint.append(gicon('cursor'), el('span', null, 'Answer by moving the sliders, then check.'));
    root.appendChild(hint);
  }

  return {
    el: root,
    value: () => (q.type === 'set' ? card.values() : value),
    ready: () => q.type === 'set' || String(value).trim() !== '',
    lock() { disabled = true; root.classList.add('is-locked'); root.lockInput?.(); root.querySelectorAll('.cf-range').forEach((r) => { r.disabled = true; }); },
    unlock() { disabled = false; root.classList.remove('is-locked'); root.querySelectorAll('.cf-range').forEach((r) => { r.disabled = false; }); const i = root.querySelector('.cq-input'); if (i) i.readOnly = false; },
    focus: () => root.focusInput?.(),
    key(e) {
      if (q.type !== 'choice' || disabled) return false;
      const n = Number(e.key) - 1;
      if (n >= 0 && n < q.choices.length) { root.choose(n); return true; }
      return false;
    },
    stop: () => card?.stop(),
  };
}

/** A marked answer: right or not, the right answer, why, and the source's own words if given. */
export function feedback(result, { retry, reveal } = {}) {
  const box = el('div', `cq-feedback ${result.correct ? 'is-right' : 'is-wrong'}`);
  box.setAttribute('role', 'status');
  const head = el('div', 'cq-feedback-head');
  head.append(gicon(result.correct ? 'check' : 'cross'), el('strong', null, result.correct ? 'Correct' : 'Not quite'));
  box.appendChild(head);
  const body = el('div', 'cq-feedback-body');
  const why = () => {
    body.replaceChildren();
    if (!result.correct && result.shown) body.appendChild(prose(`Answer: ${result.shown}`, 'cq-right'));
    if (result.explanation) body.appendChild(prose(result.explanation, 'cq-explain'));
    if (result.quote) body.appendChild(el('blockquote', 'cq-quote', result.quote));
  };
  if (result.correct || reveal) why();
  else {
    const row = el('div', 'cq-feedback-actions');
    if (retry) { const again = el('button', 'g-secondary', 'Try again'); again.type = 'button'; again.addEventListener('click', retry); row.appendChild(again); }
    const show = el('button', 'g-link', 'Show the answer');
    show.type = 'button';
    show.addEventListener('click', () => { row.remove(); why(); box.dispatchEvent(new CustomEvent('revealed', { bubbles: true })); });
    row.appendChild(show);
    body.appendChild(row);
  }
  box.appendChild(body);
  return box;
}
