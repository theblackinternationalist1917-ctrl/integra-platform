/*
 * The Goals pane's two lists.
 *
 * Plans: every plan as a card — how far along it is, what is next and when, its level if it
 * keeps points — and cards to start another or import one someone shared. With no plans yet,
 * an invitation instead of an empty grid.
 *
 * Upcoming: every open goal with a date, across all plans, as Overdue / Today / This week /
 * Later. Ticking one off here is the same as ticking it off on its map.
 */

import { agenda, planProgress, derive, walk, dueText, points, level, streak } from './goalsModel.js';
import { el, gicon, ring, motion } from './goalsKit.js';

export function homeView(host, { onOpen, onNew, onImport, onBrowse, onMenu }) {
  const root = el('div', 'gh');
  host.appendChild(root);

  function render(plans, ai) {
    if (!plans.length) { root.replaceChildren(invite(ai)); return; }
    const grid = el('div', 'gh-grid');
    plans.forEach((plan, i) => {
      const card = planCard(plan);
      grid.appendChild(card);
      motion(card, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 140, delay: Math.min(i, 4) * 12, fill: 'backwards' });
    });
    const add = el('button', 'gh-card gh-new');
    add.type = 'button';
    add.append(gicon('plus'), el('span', null, 'New board'));
    add.addEventListener('click', () => onNew('manual'));
    // Drafting with AI stays one click away once there are plans, not only on the first visit.
    const drafted = el('button', 'gh-card gh-new gh-draft');
    drafted.type = 'button';
    drafted.append(gicon('spark'), el('span', null, 'Draft with AI'));
    drafted.title = ai?.ok ? `Drafted by ${ai.model}` : ai?.reason || '';
    drafted.addEventListener('click', () => onNew('ai'));
    const imported = el('button', 'gh-card gh-new');
    imported.type = 'button';
    imported.append(gicon('import'), el('span', null, 'Import a plan'));
    imported.title = 'Add a plan someone shared with you (.integraplan)';
    imported.addEventListener('click', () => onImport());
    grid.append(add, drafted, imported);
    root.replaceChildren(el('h2', 'gh-heading', 'Plans'), grid);
  }

  function planCard(plan) {
    const card = el('button', 'gh-card');
    card.type = 'button';
    const share = planProgress(plan);
    const d = derive(plan);
    let next = null;
    let open = 0;
    let done = 0;
    for (const { node } of walk(plan.children)) {
      if (node.kind === 'frame' || plan.boardPlan && node.contribution === 'individual') continue;
      if (node.status === 'done') done += 1; else if (node.status === 'open') open += 1;
      if (d.get(node.id).next) next = node;
    }
    const top = el('div', 'gh-top');
    const r = ring(share, 46, 3.5, 'gh-ring');
    const pct = el('span', 'gh-pct', `${Math.round(share * 100)}%`);
    const figure = el('span', 'gh-figure');
    figure.append(r, pct);
    const words = el('div', 'gh-words');
    words.append(el('strong', 'gh-title', plan.title), el('span', 'gh-sub', plan.summary || `${done} done · ${open} open`));
    if (plan.shared) words.appendChild(el('span', 'gh-sub gh-shared', `Shared · ${plan.shared.name}`));
    top.append(figure, words);
    if (plan.mode === 'ai') top.appendChild(gicon('spark', 'g-icon gh-ai'));
    card.appendChild(top);
    const foot = el('div', 'gh-foot');
    if (next) {
      const line = el('span', 'gh-next');
      line.append(el('span', 'gh-next-k', 'Next'), el('span', 'gh-next-t', next.title));
      if (next.due) line.appendChild(el('span', `gh-next-d${d.get(next.id).overdue ? ' is-late' : ''}`, dueText(next.due)));
      foot.appendChild(line);
    } else foot.appendChild(el('span', 'gh-next', open ? 'Nothing unlocked yet' : 'Everything is done'));
    if (plan.points) {
      const p = points(plan);
      const s = streak(plan);
      const chip = el('span', 'gh-level', `Level ${level(p).level} · ${p} pts`);
      foot.appendChild(chip);
      if (s > 1) { const f = el('span', 'gh-streak'); f.append(gicon('flame'), el('span', null, String(s))); foot.appendChild(f); }
    }
    card.appendChild(foot);
    card.addEventListener('click', () => onOpen(plan.id));
    const showMenu = (x, y) => onMenu?.(plan, x, y);
    card.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); showMenu(e.clientX, e.clientY); });
    card.addEventListener('keydown', e => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
      e.preventDefault(); e.stopPropagation();
      const r = card.getBoundingClientRect(); showMenu(r.left + 12, r.bottom);
    });
    return card;
  }

  function invite(ai) {
    const box = el('div', 'gh-invite');
    const art = el('div', 'gh-art');
    art.appendChild(gicon('bulb', 'g-icon gh-bulb'));
    box.append(art, el('h2', 'gh-invite-title', 'Make a plan you can work with'),
      el('p', 'gh-invite-text', 'Gather goals, milestones and materials on a board. Use frames to organize the work and an Overview to explain its purpose.'));
    const row = el('div', 'gh-invite-row');
    const manual = el('button', 'g-primary', 'Start a board');
    manual.type = 'button';
    manual.addEventListener('click', () => onNew('manual'));
    const drafted = el('button', 'g-secondary');
    drafted.type = 'button';
    drafted.append(gicon('spark'), el('span', null, 'Draft one with AI'));
    drafted.title = ai.ok ? `Drafted by ${ai.model}` : ai.reason || '';
    drafted.addEventListener('click', () => onNew('ai'));
    const imported = el('button', 'g-secondary');
    imported.type = 'button';
    imported.append(gicon('import'), el('span', null, 'Import a plan'));
    imported.title = 'Add a plan someone shared with you (.integraplan)';
    imported.addEventListener('click', () => onImport());
    row.append(manual, drafted, imported);
    const browse = el('button', 'g-link', 'Or browse plans others have shared');
    browse.type = 'button';
    browse.addEventListener('click', () => onBrowse());
    box.append(row, browse);
    if (!ai.ok) box.appendChild(el('p', 'g-hint', 'No AI provider is set up, so plans are made by hand. Settings → AI adds one.'));
    return box;
  }

  return { render, el: root };
}

export function agendaView(host, { onOpen, onToggle, onMenu }) {
  const root = el('div', 'ga');
  host.appendChild(root);

  function render(plans) {
    const groups = agenda(plans);
    const parts = [];
    const labels = { overdue: 'Overdue', today: 'Today', week: 'This week', later: 'Later' };
    for (const [key, label] of Object.entries(labels)) {
      if (!groups[key].length) continue;
      const section = el('section', `ga-group is-${key}`);
      section.appendChild(el('h3', 'ga-heading', `${label} · ${groups[key].length}`));
      for (const item of groups[key]) section.appendChild(row(item));
      parts.push(section);
    }
    if (!parts.length) {
      const empty = el('div', 'ga-empty');
      empty.append(gicon('calendar', 'g-icon ga-empty-icon'), el('p', null, 'Nothing dated is open.'), el('p', 'g-hint', 'Give a goal a due date and it appears here, with reminders before it.'));
      parts.push(empty);
    }
    root.replaceChildren(...parts);
    [...root.querySelectorAll('.ga-row')].forEach((r, i) => motion(r, [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, delay: Math.min(400, i * 22), fill: 'backwards' }));
  }

  function row({ plan, node, locked }) {
    const r = el('div', `ga-row${locked ? ' is-locked' : ''}`);
    const tick = el('button', 'gd-tick');
    tick.type = 'button';
    tick.title = node.kind === 'problems' ? 'A problem set is done by passing it' : 'Mark done';
    tick.disabled = node.kind === 'problems' || node.actionable === false || locked;
    tick.appendChild(gicon(locked ? 'lock' : 'check'));
    tick.addEventListener('click', () => { r.classList.add('is-leaving'); setTimeout(() => onToggle(plan.id, node.id), 220); });
    const main = el('button', 'ga-main');
    main.type = 'button';
    main.append(el('span', 'ga-title', node.title), el('span', 'ga-plan', plan.title));
    main.addEventListener('click', () => onOpen(plan.id, node.id));
    r.append(tick, main, el('span', 'ga-due', dueText(node.due)));
    r.addEventListener('contextmenu', (e) => { e.preventDefault(); onMenu?.({ plan, node, locked }, e.clientX, e.clientY); });
    return r;
  }

  return { render, el: root };
}
