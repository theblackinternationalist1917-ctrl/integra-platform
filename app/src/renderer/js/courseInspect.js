/*
 * Reviewing a course before it is handed out: every lesson step, figure, question, key and
 * explanation on one page, the way a teacher reads a textbook chapter before assigning it. Anything
 * can be cut (a step, a question, a whole lesson or set); nothing can be rewritten here, so what a
 * class receives is always something Integra checked. Approving a draft makes it shareable.
 */

import { el, gicon, iconButton, motion, plainError } from './goalsKit.js';
import { prose } from './goalsQuiz.js';
import { figureCard } from './courseFigures.js';
import { courseVisual, stopVisuals } from './courseVisual.js';
import { itemLabel } from './courseFormat.js';
import { readingSections, unitGlossary, editReference } from './courseReference.js';

const LETTERS = 'ABCDEF';

export function courseInspect(host, { api, pushEscape, onChanged }) {
  /** A part AI teaches, as rows: its aim, ideas (with examples and media), checks, misconceptions, bank, written prompts. */
  function dynamicRows(item) {
    const rows = [{ step: { type: 'aim', body: item.aim } }];
    if (item.kind === 'lesson') {
      item.ideas.forEach((idea, n) => {
        rows.push({ step: { type: 'idea', body: `**${n + 1}.** ${idea.text}${idea.example ? `\n\n*Example.* ${idea.example}` : ''}` } });
        for (const m of idea.media) rows.push({ step: m });
        for (const q of item.checks.filter((c) => c.idea === idea.id)) rows.push({ cut: { question: q.id }, step: { type: 'check', question: q } });
      });
      for (const q of item.checks.filter((c) => !c.idea)) rows.push({ cut: { question: q.id }, step: { type: 'check', question: q } });
      if (item.misconceptions.length) rows.push({ step: { type: 'misconceptions', body: item.misconceptions.map((m) => `- ${m}`).join('\n') } });
    } else {
      for (const q of item.bank) rows.push({ cut: { question: q.id }, step: { type: 'check', question: q } });
      for (const q of item.written) rows.push({ cut: { question: q.id }, step: { type: 'written', question: q } });
    }
    return rows;
  }

  const root = el('section', 'cl ci');
  root.hidden = true;
  host.appendChild(root);
  let release = null;
  let figures = [];

  async function open(id) {
    let course;
    try { course = await api.courses.full(id); } catch (e) { onChanged?.(null, plainError(e)); return; }
    root.hidden = false;
    release?.();
    release = pushEscape(close);
    draw(course, []);
    motion(root, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
  }
  function close() {
    stopVisuals(root);
    figures.forEach((f) => f.stop()); figures = [];
    release?.(); release = null;
    root.hidden = true;
    root.replaceChildren();
  }

  function draw(course, cuts) {
    stopVisuals(root);
    figures.forEach((f) => f.stop()); figures = [];
    const head = el('header', 'cl-head');
    const x = iconButton('close', 'Close the review', 'g-btn');
    x.addEventListener('click', close);
    const titles = el('div', 'cl-titles');
    titles.append(el('span', 'cl-kicker', course.status === 'draft' ? 'Review before handing out · Draft' : 'Review'), el('h2', 'cl-title', course.title));
    head.append(x, titles);
    const stage = el('div', 'cl-stage');
    const page = el('div', 'cl-card ci-page');
    const intro = el('p', 'ci-intro', 'Check what a learner will see, including explanations, definitions, and answer keys. Edit reference material in a draft and cut activities that need to be replaced. Save your changes before handing the course out.');
    page.appendChild(intro);
    if (course.notes?.length) {
      const notes = el('div', 'ci-notes');
      notes.append(el('strong', null, 'Authoring and review notes'), ...course.notes.map((n) => el('p', null, n)));
      page.appendChild(notes);
    }
    const isCut = (c) => cuts.some((k) => k.item === c.item && k.step === c.step && k.question === c.question);
    const toggle = (c) => draw(course, isCut(c) ? cuts.filter((k) => !(k.item === c.item && k.step === c.step && k.question === c.question)) : [...cuts, c]);
    const cutButton = (c, label) => {
      const b = el('button', `ci-cut${isCut(c) ? ' is-on' : ''}`, isCut(c) ? 'Keep' : label);
      b.type = 'button';
      b.addEventListener('click', () => toggle(c));
      return b;
    };
    const canEdit = course.status === 'draft' && Boolean(api.courses.reviseReference);
    const edit = (unit, item) => {
      const label = item ? 'Edit reading' : 'Edit glossary';
      const b = el('button', 'ci-cut', label);
      b.type = 'button';
      b.disabled = cuts.length > 0;
      b.onclick = () => editReference(root, item?.sections || unit.glossary || [], {
        glossary: !item,
        save: async entries => {
          const next = await api.courses.reviseReference(course.id, { unitId: unit.id, itemId: item?.id, entries });
          const scroll = stage.scrollTop;
          onChanged?.(next.id); draw(next, []);
          root.querySelector('.cl-stage').scrollTop = scroll;
        },
      });
      return b;
    };
    let fig = 0;
    course.units.forEach((unit, u) => {
      page.appendChild(el('h3', 'ci-unit', `Unit ${u + 1} · ${unit.title}`));
      if (unit.glossary?.length) {
        const glossary = unitGlossary(unit.glossary); glossary.open = true; page.append(glossary);
      }
      if (canEdit) page.append(edit(unit));
      for (const item of unit.items) {
        const whole = { item: item.id };
        const box = el('section', `ci-item${isCut(whole) ? ' is-cut' : ''}`);
        const top = el('div', 'ci-item-head');
        const taught = item.approach === 'dynamic';
        top.append(el('span', 'ci-kind', `${itemLabel(item.kind)}${taught ? ' · taught by AI' : ''}`), el('strong', null, item.title), el('span', 'g-spacer'));
        if (item.kind === 'reading') {
          if (canEdit) top.append(edit(unit, item));
          top.append(cutButton(whole, 'Cut reading'));
          box.append(top, readingSections(item.sections)); page.append(box);
          continue;
        }
        // In a Dynamic course a written part can be handed to AI to teach, from what it already holds.
        if (course.mode === 'dynamic' && !taught && !cuts.length) {
          const teach = el('button', 'ci-cut', 'Let AI teach this');
          teach.type = 'button';
          teach.addEventListener('click', async () => {
            try { const done = await api.learning.teachWithAI(course.id, item.id); onChanged?.(course.id); draw(await api.courses.full(course.id), []);
              if (done.dropped) intro.textContent = `${done.dropped} interactive part${done.dropped === 1 ? '' : 's'} could not be carried over and were left out.`; }
            catch (e) { intro.textContent = plainError(e); }
          });
          top.appendChild(teach);
        }
        top.appendChild(cutButton(whole, item.kind === 'lesson' ? 'Cut lesson' : 'Cut set'));
        box.appendChild(top);
        const rows = taught ? dynamicRows(item) : item.kind === 'lesson'
          ? item.steps.map((s, k) => ({ cut: { item: item.id, step: k }, step: s }))
          : item.questions.map((q) => ({ cut: { question: q.id }, step: { type: 'check', question: q } }));
        for (const { cut, step } of rows) {
          const row = el('div', `ci-row is-${step.type}${(cut && isCut(cut)) || isCut(whole) ? ' is-cut' : ''}`);
          const body = el('div', 'ci-body');
          if (step.type === 'read') body.appendChild(prose(step.body, 'ci-prose'));
          if (step.type === 'visual') body.appendChild(courseVisual(step.visual));
          if (step.type === 'quote') body.append(el('blockquote', 'cq-quote', step.text), el('span', 'ci-meta', step.source || ''));
          if (step.type === 'figure') { body.appendChild(figure(step.figure, ++fig, step.task)); }
          if (step.type === 'check') body.appendChild(question(step.question, () => ++fig));
          if (['aim', 'idea', 'misconceptions'].includes(step.type)) body.appendChild(prose(step.body, 'ci-prose'));
          if (step.type === 'written') body.append(prose(step.question.prompt, 'ci-prose'), el('p', 'ci-key', `Rubric: ${step.question.rubric}`), prose(`*A good answer:* ${step.question.answer}`, 'cq-explain'));
          row.append(el('span', 'ci-type', { read: 'Read', quote: 'Quote', figure: 'Figure', visual: 'Visual', aim: 'Aim', idea: 'Idea', misconceptions: 'Watch for', written: 'Written',
            check: item.kind === 'lesson' ? 'Check' : 'Question' }[step.type]), body, cut ? cutButton(cut, 'Cut') : el('span'));
          box.appendChild(row);
        }
        page.appendChild(box);
      }
    });
    stage.appendChild(page);
    const foot = el('footer', 'cl-foot');
    const status = el('span', 'cl-count', cuts.length ? `${cuts.length} cut${cuts.length === 1 ? '' : 's'} not saved` : course.status === 'draft' ? 'A draft until approved' : 'Approved');
    const save = el('button', 'g-secondary', 'Save cuts');
    save.type = 'button';
    save.disabled = !cuts.length;
    save.addEventListener('click', async () => {
      try { const next = await api.courses.cut(course.id, cuts); onChanged?.(next.id); draw(next, []); } catch (e) { status.textContent = plainError(e); }
    });
    const approve = el('button', 'g-primary cl-go', course.status === 'draft' ? (cuts.length ? 'Save and approve' : 'Approve course') : 'Done');
    approve.type = 'button';
    approve.addEventListener('click', async () => {
      try {
        if (cuts.length) await api.courses.cut(course.id, cuts);
        if (course.status === 'draft') await api.courses.approve(course.id);
        onChanged?.(course.id);
        close();
      } catch (e) { status.textContent = plainError(e); }
    });
    foot.append(status, el('span', 'g-spacer'), save, approve);
    root.replaceChildren(head, stage, foot);
  }

  function figure(raw, number, task, at) {
    const wrap = el('div', 'ci-figure');
    try {
      const card = figureCard(raw, { number, task, at: at || {} });
      figures.push(card);
      wrap.appendChild(card.el);
    } catch (e) { wrap.appendChild(el('p', 'gw-error', plainError(e))); }
    const meta = [raw.use && `Stands for: ${raw.use}`, task && `Task: ${task}`].filter(Boolean).join(' · ');
    if (meta) wrap.appendChild(el('p', 'ci-meta', meta));
    return wrap;
  }

  function question(q, nextFigure) {
    const box = el('div', 'ci-question');
    box.appendChild(prose(q.prompt, 'ci-prose'));
    if (q.figure) box.appendChild(figure(q.figure, nextFigure(), '', q.at));
    if (q.type === 'choice') {
      const list = el('ol', 'ci-choices');
      q.choices.forEach((c, i) => {
        const li = el('li', i === q.answer ? 'is-key' : '');
        li.append(el('span', 'cq-letter', LETTERS[i]), prose(c, 'cq-choice-text'));
        if (i === q.answer) li.appendChild(gicon('check'));
        list.appendChild(li);
      });
      box.appendChild(list);
    } else {
      const key = q.type === 'set' ? `Move the sliders until ${q.target.value} = ${q.target.equals}${q.target.tolerance ? ` (±${q.target.tolerance})` : ''}`
        : `Answer: ${Math.round(q.answer * 10000) / 10000}${q.unit ? ` ${q.unit}` : ''}${q.tolerance ? ` (±${Math.round(q.tolerance * 10000) / 10000})` : ''}${q.type === 'read' ? ' — computed from the figure' : ''}`;
      box.appendChild(el('p', 'ci-key', key));
    }
    if (q.explanation) box.appendChild(prose(q.explanation, 'cq-explain'));
    if (q.quote) box.appendChild(el('blockquote', 'cq-quote', q.quote));
    return box;
  }

  return { open, close, get isOpen() { return !root.hidden; } };
}
