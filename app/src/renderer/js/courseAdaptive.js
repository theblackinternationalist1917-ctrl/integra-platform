/*
 * Two screens of a Dynamic course that are not lessons:
 *
 *   practice AI shapes   a set drawn from the course's bank for what you have not shown yet, and a
 *                        written prompt. Integra marks the bank when you hand it in; AI reads the
 *                        written answer against its rubric and says how sure it is — or it waits,
 *                        kept, until AI is available. You can disagree with an assessment
 *   the quick check      one question per objective, from the course's own sets, to find where to
 *                        start; it can be skipped, and needs no AI
 *
 * A hint (AI, never giving the answer) makes that answer assisted. Nothing here declares anything.
 */

import { el, gicon, iconButton, motion, plainError } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { courseQuestion } from './courseQuestion.js';

const VERDICT = { meets: 'Meets the rubric', partly: 'Partly there', not_yet: 'Not yet' };

export function courseAdaptive(host, { api, pushEscape, onFinished, onClose }) {
  const root = el('section', 'cl cp ca');
  root.hidden = true;
  host.appendChild(root);
  let release = null, s = null;

  function shell(kicker, title) {
    const head = el('header', 'cl-head');
    const x = iconButton('close', 'Close', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'cl-titles');
    titles.append(el('span', 'cl-kicker', kicker), el('h2', 'cl-title', title));
    head.append(x, titles);
    const stage = el('div', 'cl-stage'), card = el('article', 'cl-card');
    stage.appendChild(card);
    const foot = el('footer', 'cl-foot'), status = el('span', 'cl-count');
    foot.append(status, el('span', 'g-spacer'));
    root.replaceChildren(head, stage, foot);
    return { card, foot, status };
  }
  function show() {
    root.hidden = false;
    release?.(); release = pushEscape(close);
    motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  }
  function close() {
    for (const w of s?.widgets || []) w.stop?.();
    release?.(); release = null;
    root.hidden = true; root.replaceChildren();
    onClose?.();
  }
  const button = (label, cls = 'g-secondary') => { const b = el('button', cls, label); b.type = 'button'; return b; };

  /** Question widgets in a column; written prompts as a box to write in. */
  function questions(card, list, prompt, hints = {}) {
    const widgets = new Map();
    list.forEach((q, n) => {
      const box = el('section', 'ca-q');
      box.appendChild(el('span', 'cl-check-k', `Question ${n + 1}`));
      const w = courseQuestion(q, { figure: n + 1 });
      widgets.set(q.id, w);
      box.appendChild(w.el);
      if (hints.on) {
        const hint = button('Hint', 'g-link ca-hint');
        hint.addEventListener('click', () => hints.ask(q.id, box, hint));
        box.appendChild(hint);
        if (hints.shown?.[q.id]) box.appendChild(hintNote(hints.shown[q.id]));
      }
      card.appendChild(box);
    });
    let written = null;
    if (prompt) {
      const box = el('section', 'ca-q ca-written');
      box.append(el('span', 'cl-check-k', 'In your own words'), prose(prompt.prompt, 'cq-prompt'));
      written = el('textarea', 'gw-input ca-text');
      written.rows = 5; written.maxLength = 4000; written.placeholder = 'Write a few sentences…';
      box.appendChild(written);
      card.appendChild(box);
    }
    s.widgets = [...widgets.values()];
    return { answers() { const out = Object.fromEntries([...widgets].map(([id, w]) => [id, w.value()])); if (prompt && written.value.trim()) out[prompt.id] = written.value; return out; } };
  }
  const hintNote = (h) => { const p = el('div', 'ct-turn is-hint'); p.append(el('span', 'ct-label', 'Hint'), prose(h.text, 'cl-prose'), el('span', 'ct-by', `Written by ${h.by}`)); return p; };

  // --- practice AI shapes ----------------------------------------------------------------------
  async function practice(where, course, unit, item) {
    s = { where, item, widgets: [], hints: {} };
    show();
    const { card, status } = shell(`${unit.title} · Practice shaped for you`, item.title);
    status.textContent = 'Choosing questions…';
    try { take(await api.learning.practice(where, item.id, { type: 'open' })); } catch (e) { status.textContent = plainError(e); card.appendChild(el('p', 'gw-error', plainError(e))); }
  }

  function take(set) {
    if (set.submitted) return review(set);
    const { card, foot, status } = shell('Practice shaped for you', s.item.title);
    card.appendChild(el('p', 'ci-intro', 'Chosen for what you have not shown yet. Answer what you can; a hint is there if you are stuck.'));
    const form = questions(card, set.questions, set.prompt, { on: true, shown: s.hints, ask: async (qid, box, b) => {
      b.disabled = true; status.textContent = 'Thinking of a hint…';
      try { const r = await api.learning.practice(s.where, s.item.id, { type: 'hint', question: qid }); s.hints[qid] = r.hint; box.appendChild(hintNote(r.hint)); status.textContent = ''; }
      catch (e) { status.textContent = plainError(e); b.disabled = false; }
    } });
    const hand = button('Hand in', 'g-primary cl-go');
    hand.addEventListener('click', async () => {
      hand.disabled = true; status.textContent = 'Marking…';
      try { review(await api.learning.practice(s.where, s.item.id, { type: 'submit', answers: form.answers() })); }
      catch (e) { status.textContent = plainError(e); hand.disabled = false; }
    });
    foot.appendChild(hand);
  }

  function review(set) {
    const { card, foot, status } = shell(set.attempt?.pass ? 'Passed' : 'Not passed yet', s.item.title);
    const a = set.attempt;
    card.appendChild(el('h3', 'ca-score', `${a.score} of ${a.total} right`));
    set.questions.forEach((q, n) => {
      const r = set.results[q.id];
      const row = el('section', `cp-item ${r.correct ? 'is-right' : 'is-wrong'}`);
      const mark = el('span', 'cp-mark'); mark.appendChild(gicon(r.correct ? 'check' : 'cross'));
      const body = el('div', 'cp-body');
      body.appendChild(prose(q.prompt, 'cp-prompt'));
      if (!r.correct) body.appendChild(prose(`Answer: ${r.shown}`, 'cq-right'));
      if (r.explanation) body.appendChild(prose(r.explanation, 'cq-explain'));
      if (set.hinted.includes(q.id)) body.appendChild(el('p', 'ct-by', 'After a hint'));
      row.append(el('span', 'cp-n', String(n + 1)), mark, body);
      card.appendChild(row);
    });
    for (const w of set.written) {
      const box = el('section', `ca-written is-${w.status}${w.disputed ? ' is-disputed' : ''}`);
      box.append(el('span', 'cl-check-k', 'Your written answer'), prose(w.response, 'cl-prose'));
      if (w.status === 'pending') {
        box.appendChild(el('p', 'ct-by', w.reason ? `Kept to assess later: ${w.reason}` : 'Waiting to be assessed'));
        const now = button('Assess now');
        now.addEventListener('click', async () => { now.disabled = true; status.textContent = 'Reading your answer…';
          try { review(await api.learning.practice(s.where, s.item.id, { type: 'assess' })); } catch (e) { status.textContent = plainError(e); now.disabled = false; } });
        box.appendChild(now);
      } else {
        box.append(el('strong', `ca-verdict is-${w.verdict}`, `${VERDICT[w.verdict]}${w.sure ? '' : ' · the assessment is unsure'}`), prose(w.feedback, 'cq-explain'));
        if (w.missing?.length) box.appendChild(el('p', 'ci-meta', `Still to show: ${w.missing.join('; ')}`));
        box.appendChild(el('span', 'ct-by', `Assessed by ${w.by.model}${w.disputed ? ' · you disagreed, so it does not count' : ''}`));
        if (!w.disputed) {
          const disagree = button('I disagree', 'g-link');
          disagree.addEventListener('click', async () => {
            try { await api.learning.dispute(s.where, w.id); w.disputed = true; review(set); } catch (e) { status.textContent = plainError(e); }
          });
          box.appendChild(disagree);
        }
      }
      card.appendChild(box);
    }
    const again = button('Another set');
    again.addEventListener('click', async () => { try { take(await api.learning.practice(s.where, s.item.id, { type: 'open' })); } catch (e) { status.textContent = plainError(e); } });
    const done = button('Back to the course', 'g-primary cl-go');
    done.addEventListener('click', close);
    foot.append(again, done);
    onFinished?.();
  }

  // --- the quick check -------------------------------------------------------------------------
  function quick(where, list, title) {
    s = { where, widgets: [] };
    show();
    const { card, foot, status } = shell('Quick check', title);
    card.appendChild(el('p', 'ci-intro', `${list.length} questions to find where to start. Leave any you do not know; nothing here is a grade.`));
    const form = questions(card, list, null);
    const skip = button('Skip');
    skip.addEventListener('click', async () => { try { await api.learning.quick(where, null); close(); onFinished?.(); } catch (e) { status.textContent = plainError(e); } });
    const go = button('Done', 'g-primary cl-go');
    go.addEventListener('click', async () => {
      go.disabled = true;
      try { await api.learning.quick(where, form.answers()); close(); onFinished?.(); } catch (e) { status.textContent = plainError(e); go.disabled = false; }
    });
    foot.append(skip, go);
  }

  return { practice, quick, close, get isOpen() { return !root.hidden; } };
}
