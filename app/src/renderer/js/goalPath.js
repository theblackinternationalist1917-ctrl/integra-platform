/*
 * Up next: one of the assistant panel's pages (activity.js), behind its own button in the panel's
 * header — a simple way to watch progress while doing the work. One plan as a chain: the goal you
 * are on, then the next, then the one after that, down to the end. Nothing is labelled; the line,
 * the crimson ring on the current goal and the fading of the later ones say which is which.
 *
 * The order is the map's own (goalsModel.sequence), so the chain, the map's crimson "next" and the
 * plan cards agree. It follows the plan on the map; with Goals closed, the plan last followed (or
 * the one whose next goal is due soonest). The plan's name steps to the next plan.
 *
 * Ticking a goal here is ticking it on the map (the same locks, the same save); clicking a goal's
 * name opens Goals at it.
 */

import { derive, sequence, walk, dueText, deadline } from './goalsModel.js';
import { el, gicon, motion } from './goalsKit.js';

const KIND = { problems: 'Problem set', milestone: 'Milestone' };
const FOLLOW = 'integra:goals:follow';
/** The open vault (collabSetup.js tells it): its folder, and its shared-vault id when it is shared. */
const here = { root: null, shared: null };
export function upNextVault(root, shared = null) { here.root = root || null; here.shared = shared || null; live?.refresh(); }
// The plan followed is remembered per vault: switching in one does not move another.
const followKey = () => (here.root ? `${FOLLOW}:${here.root}` : FOLLOW);
const followed = (key = followKey()) => { try { return localStorage.getItem(key); } catch { return null; } };
const follow = (id) => { try { localStorage.setItem(followKey(), id); } catch { /* this session only */ } };
let live = null; // the page, while it is showing

export function goalPath({ pages, plan: onMap, plans: allPlans, open, markDone, reload }) {

  pages.register('path', {
    title: 'Up next',
    bare: true,
    make() {
      const root = el('div', 'gp');
      let frame = 0;
      let lastNow = null;
      live = {
        el: root,
        refresh() {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => { lastNow = draw(root, lastNow); });
        },
        destroy() { cancelAnimationFrame(frame); live = null; },
      };
      reload?.(); // the plans as they are now, then drawn again
      return live;
    },
  });

  /**
   * The plan to show: the one on the map; else the one you last followed in this vault; else, in a
   * shared vault, the vault's own shared plan; else the one followed before plans were followed per
   * vault; else the soonest due.
   */
  function choose(plans) {
    const mapped = onMap();
    if (mapped) { follow(mapped.id); return mapped; }
    const soon = (p) => { const [id] = sequence(p); const hit = id && [...walk(p.children)].find((h) => h.node.id === id); return deadline(hit?.node.due) ?? Infinity; };
    const soonest = (list) => [...list].sort((a, b) => soon(a) - soon(b))[0] || null;
    const kept = plans.find((p) => p.id === followed());
    if (kept) return kept;
    const ours = here.shared ? plans.filter((p) => p.shared?.vault === here.shared) : [];
    if (ours.length) return soonest(ours);
    return plans.find((p) => p.id === followed(FOLLOW)) || soonest(plans);
  }

  /** Draws the chain; returns the id of the goal on top, to notice when it changes. */
  function draw(root, lastNow) {
    const plans = allPlans() || [];
    const plan = choose(plans);
    if (!plan) {
      const empty = el('div', 'gp-empty');
      empty.append(gicon('bulb', 'g-icon gp-empty-icon'), el('p', null, 'No plans yet. The light bulb opens Goals.'));
      root.replaceChildren(empty);
      return null;
    }
    const d = derive(plan);
    const ids = sequence(plan);
    const trail = new Map();
    const byId = new Map();
    let done = 0;
    let total = 0;
    for (const { node, parent } of walk(plan.children)) {
      trail.set(node.id, parent ? [...trail.get(parent.id), parent.title] : []);
      byId.set(node.id, node);
      if (node.status !== 'failed') total += 1;
      if (node.status === 'done') done += 1;
    }

    // The plan: its name (a step to the next plan, if there is one) over a thin bar of the share done.
    const head = el(plans.length > 1 ? 'button' : 'div', 'gp-plan');
    head.title = `${done} of ${total} done${plans.length > 1 ? ' — click for the next plan' : ''}`;
    if (plans.length > 1) {
      head.type = 'button';
      head.addEventListener('click', () => { const i = plans.indexOf(plan); follow(plans[(i + 1) % plans.length].id); live?.refresh(); });
    }
    const bar = el('span', 'gp-bar');
    const fill = el('span', 'gp-bar-fill');
    fill.style.width = `${total ? (done / total) * 100 : 0}%`;
    bar.appendChild(fill);
    head.append(el('span', 'gp-plan-title', plan.title), bar);
    const parts = [head];

    if (!ids.length) {
      const end = el('div', 'gp-empty');
      end.append(gicon('check', 'g-icon gp-empty-icon'), el('p', null, total ? 'Everything in this plan is done.' : 'This plan has no goals yet.'));
      root.replaceChildren(...parts, end);
      return null;
    }

    const chain = el('ol', 'gp-chain');
    ids.forEach((id, i) => chain.appendChild(stop(plan, byId.get(id), d.get(id), trail.get(id), i)));
    const end = el('li', 'gp-end');
    end.title = 'The plan is complete';
    end.appendChild(gicon('flag', 'g-icon'));
    chain.appendChild(end);
    parts.push(chain);
    root.replaceChildren(...parts);

    // The first drawing arrives in order; after that, only a new goal on top is announced.
    const first = ids[0];
    const top = chain.firstChild;
    if (lastNow == null) {
      [...chain.children].forEach((node, i) => motion(node,
        [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, delay: Math.min(360, i * 30), fill: 'backwards' }));
    } else if (lastNow !== first) {
      motion(top, [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], { duration: 320 });
    }
    return first;
  }

  /** One goal on the line. The first is the one you are on: ringed, larger, with what it is about. */
  function stop(plan, node, info, crumbs, i) {
    const place = i === 0 ? 'is-current' : i === 1 ? 'is-next' : 'is-later';
    const li = el('li', `gp-stop ${place}${info.locked ? ' is-locked' : ''}`);
    li.dataset.id = node.id;
    const problems = node.kind === 'problems';
    const tick = el('button', 'gd-tick gp-tick');
    tick.type = 'button';
    tick.disabled = info.locked || (problems && i > 0);
    tick.title = problems ? (i === 0 ? 'Open the problem set' : 'A problem set is done by passing it')
      : info.locked ? 'Waits for the goals before it' : 'Mark done';
    tick.appendChild(gicon(info.locked ? 'lock' : problems ? 'question' : 'check'));
    tick.addEventListener('click', () => (problems ? open(plan.id, node.id) : leave(li, () => markDone(plan.id, node.id))));

    const main = el('button', 'gp-main');
    main.type = 'button';
    main.title = 'Open in Goals';
    main.appendChild(el('span', 'gp-title', node.title));
    const sub = [crumbs.join(' › '), KIND[node.kind]].filter(Boolean).join(' · ');
    if (sub) main.appendChild(el('span', 'gp-crumb', sub));
    // The goal you are on shows all of itself: its description in full, its date centred under it.
    // The goals after it show only their names.
    const due = i === 0 && node.due && el('span', `gp-due${info.overdue ? ' is-late' : ''}`, dueText(node.due));
    const about = (node.detail || '').trim();
    if (i === 0 && about) main.appendChild(el('span', 'gp-detail', about));
    if (i === 0 && due) main.appendChild(due);
    main.addEventListener('click', () => open(plan.id, node.id));

    li.append(tick, main);
    return li;
  }

  /** A ticked goal slides away before the chain closes up. */
  function leave(node, then) {
    node.classList.add('is-leaving');
    setTimeout(then, 200);
  }

  return { refresh() { live?.refresh(); } };
}
