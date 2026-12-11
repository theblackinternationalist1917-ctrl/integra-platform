/*
 * Goals, as data: what state each goal is in, how far a branch has got, points, streaks, what is
 * coming up. Pure functions of a plan and the time, so the map, the drawer and the agenda agree,
 * and so all of it can be tested without a window.
 *
 * A goal is `open`, `done` or `failed` — the only states anyone sets. Everything else is derived:
 * `overdue` (past its date and still open), `locked` (in a branch set to go in order, an earlier
 * goal is still open), `next` (the open goal to do first), and a branch's progress stage. The
 * words are deliberately neutral: a plan may be for linear algebra or for moving house.
 */

const DAY = 86400000;
const DUE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/** When a due value falls due: a date alone means the end of that day, local time. */
export function deadline(due) {
  if (!due || !DUE.test(due)) return null;
  const [date, time] = due.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time ? time.split(':').map(Number) : [23, 59];
  return new Date(y, m - 1, d, hh, mm, time ? 0 : 59).getTime();
}

/** Every goal, depth first, with its parent and depth. */
export function* walk(nodes, parent = null, depth = 0) {
  for (const node of nodes || []) {
    yield { node, parent, depth };
    yield* walk(node.children, node, depth + 1);
  }
}

export function find(plan, id) {
  for (const hit of walk(plan?.children)) if (hit.node.id === id) return hit;
  return null;
}

/**
 * Per goal: `{status, overdue, locked, progress, complete, next, at}`. `progress` is the share of
 * the goal done (its own status when it is done, else the mean of its sub-goals); `complete`
 * means it and everything under it is done.
 */
export function derive(plan, now = Date.now()) {
  const out = new Map();
  const visit = (nodes, parentLocked, ordered) => {
    let blocked = false;
    let sum = 0;
    let all = true;
    for (const node of nodes) {
      const locked = parentLocked || (ordered && blocked);
      const at = deadline(node.due);
      const kids = node.children || [];
      const inner = kids.length ? visit(kids, locked, node.ordered) : null;
      const progress = node.kind === 'frame' ? inner?.progress || 0 : node.status === 'done' ? 1 : inner ? inner.progress : 0;
      const complete = node.kind === 'frame' ? !!inner?.all : node.status === 'done' && (!inner || inner.all);
      out.set(node.id, {
        status: node.status, locked, progress, complete, at, next: false,
        overdue: node.status === 'open' && at != null && at < now,
      });
      // A failed goal is settled: it does not hold the rest of the branch back.
      if (node.kind !== 'frame' && node.status === 'open') blocked = true;
      sum += progress;
      all = all && complete;
    }
    return { progress: nodes.length ? sum / nodes.length : 0, all };
  };
  visit(plan?.children || [], false, false);
  // The goal to do next: open, unlocked, with nothing open under it — earliest date first, then order.
  let best = null;
  for (const { node } of walk(plan?.children)) {
    const d = out.get(node.id);
    const leaf = !(node.children || []).some((c) => c.status === 'open');
    if (node.kind === 'frame' || node.actionable === false || node.status !== 'open' || d.locked || !leaf) continue;
    if (!best || (d.at ?? Infinity) < (out.get(best).at ?? Infinity)) best = node.id;
  }
  if (best) out.get(best).next = true;
  return out;
}

/**
 * Every open goal in the order it comes up: the next goal, then the one that would be next once
 * that is done, and so on. The map's own rules (order, locks, dates) decide the list, so a
 * branch's goal follows its sub-goals and an ordered branch reads in order.
 */
export function sequence(plan, now = Date.now()) {
  const copy = structuredClone({ children: plan?.children || [] });
  const out = [];
  for (;;) {
    let id = null;
    for (const [k, v] of derive(copy, now)) if (v.next) { id = k; break; }
    if (!id) return out;
    find(copy, id).node.status = 'done';
    out.push(id);
  }
}

/** A branch's progress, as a word that suits any kind of goal. */
export function stage(progress) {
  if (progress >= 1) return 'Complete';
  if (progress >= 0.8) return 'Nearly there';
  if (progress >= 0.5) return 'Halfway';
  if (progress > 0) return 'Underway';
  return 'Not started';
}

/** The whole plan's share done. */
export function planProgress(plan) {
  if (plan?.boardPlan) {
    const work = [...walk(plan.children)].map(h => h.node).filter(n => n.kind !== 'frame' && n.contribution !== 'individual');
    return work.length ? work.filter(n => n.status === 'done').length / work.length : 0;
  }
  const top = plan?.children || [];
  if (!top.length) return 0;
  const d = derive(plan);
  return top.reduce((sum, n) => sum + d.get(n.id).progress, 0) / top.length;
}

/** Points for a goal. A problem set scores by its passing attempt, and less after a fail. */
export function pointsFor(node) {
  if (node.kind === 'frame') return 0;
  if (node.status !== 'done') return 0;
  if (node.kind === 'milestone') return 25;
  if (node.kind === 'problems') {
    const attempts = node.attempts || [];
    const pass = attempts.find((a) => a.pass);
    if (!pass) return 10;
    const earned = 10 + Math.round((20 * pass.score) / Math.max(1, pass.total));
    return attempts.indexOf(pass) > 0 ? Math.round(earned / 2) : earned;
  }
  return 10;
}

export function points(plan) {
  let total = 0;
  const d = derive(plan);
  for (const { node, depth } of walk(plan?.children)) {
    total += pointsFor(node);
    if (depth === 0 && (node.children || []).length && d.get(node.id).progress >= 1) total += 20;
  }
  return total;
}

/** Levels at 0, 50, 150, 300, 500… points: each one 50 more than the last. */
export function level(total) {
  let n = 1;
  while (total >= 25 * n * (n + 1)) n += 1;
  const floor = 25 * (n - 1) * n;
  const ceil = 25 * n * (n + 1);
  return { level: n, into: total - floor, span: ceil - floor };
}

const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

/** Days in a row, up to today, with at least one goal done. Today not yet counts as unbroken. */
export function streak(plan, now = Date.now()) {
  const days = new Set();
  for (const { node } of walk(plan?.children)) if (node.completedAt) days.add(dayKey(node.completedAt));
  let count = 0;
  let t = now;
  if (!days.has(dayKey(t))) t -= DAY;
  while (days.has(dayKey(t))) { count += 1; t -= DAY; }
  return count;
}

/** Open goals with dates across plans: overdue, today, this week, later. */
export function agenda(plans, now = Date.now()) {
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  const today = end.getTime();
  const week = today + 6 * DAY;
  const groups = { overdue: [], today: [], week: [], later: [] };
  for (const plan of plans || []) {
    const d = derive(plan, now);
    for (const { node } of walk(plan.children)) {
      const info = d.get(node.id);
      if (node.status !== 'open' || info.at == null) continue;
      const item = { plan, node, at: info.at, locked: info.locked };
      if (info.at < now) groups.overdue.push(item);
      else if (info.at <= today) groups.today.push(item);
      else if (info.at <= week) groups.week.push(item);
      else groups.later.push(item);
    }
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.at - b.at);
  return groups;
}

/** How many goals want attention: overdue, or due within a day. For the light bulb's dot. */
export function attention(plans, now = Date.now()) {
  let n = 0;
  for (const plan of plans || []) {
    for (const { node } of walk(plan.children)) {
      const at = deadline(node.due);
      if (node.status === 'open' && at != null && at < now + DAY) n += 1;
    }
  }
  return n;
}

const TIME = { hour: 'numeric', minute: '2-digit' };

/** A due date in words: "Today, 17:00", "Tomorrow", "Fri 3 Oct", "2 days overdue". */
export function dueText(due, now = Date.now()) {
  const at = deadline(due);
  if (at == null) return '';
  const timed = due.includes('T');
  const time = timed ? new Date(at).toLocaleTimeString(undefined, TIME) : '';
  const startOf = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const days = Math.round((startOf(at) - startOf(now)) / DAY);
  if (at < now) {
    const late = Math.max(0, Math.round((startOf(now) - startOf(at)) / DAY));
    return late === 0 ? `Overdue${time ? `, ${time}` : ''}` : `${late} day${late === 1 ? '' : 's'} overdue`;
  }
  const word = days === 0 ? 'Today' : days === 1 ? 'Tomorrow'
    : new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return time ? `${word}, ${time}` : word;
}

// --- editing -------------------------------------------------------------------------------

let counter = 0;
/** A client id the store accepts (4–16 lowercase letters and digits). */
export function newId() {
  counter = (counter + 1) % 1296;
  return (Date.now().toString(36) + counter.toString(36).padStart(2, '0')).slice(-12);
}

export function newGoal(title = 'New goal', extra = {}) {
  return { id: newId(), title, detail: '', kind: 'task', due: null, status: 'open', note: '', ordered: false,
    collapsed: false, sources: [], completedAt: null, children: [], attempts: [], set: null, ...extra };
}

/** The list a goal sits in (the plan's own for a branch). */
export function siblings(plan, id) {
  const hit = find(plan, id);
  if (!hit) return null;
  return hit.parent ? hit.parent.children : plan.children;
}

export function removeGoal(plan, id) {
  const list = siblings(plan, id);
  const i = list ? list.findIndex((n) => n.id === id) : -1;
  if (i >= 0) list.splice(i, 1);
  return i >= 0;
}

export function moveGoal(plan, id, by) {
  const list = siblings(plan, id);
  const i = list ? list.findIndex((n) => n.id === id) : -1;
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j], list[i]];
  return true;
}

/** Put a goal (with everything under it) under `parentId` — the top level for null — at `index`
    in that list, last when omitted. Refused when it would loop (a goal cannot go under itself or
    one of its own sub-goals) or change nothing. Statuses, sets and attempts travel with it. */
export function placeGoal(plan, id, parentId, index) {
  const hit = find(plan, id);
  if (!hit || id === parentId) return false;
  const parent = parentId ? find(plan, parentId)?.node : null;
  if (parentId && (!parent || [...walk(hit.node.children)].some((h) => h.node.id === parentId))) return false;
  const from = hit.parent ? hit.parent.children : plan.children;
  const to = parent ? (parent.children ||= []) : plan.children;
  const was = from.indexOf(hit.node);
  let at = Math.max(0, Math.min(index ?? to.length, to.length));
  if (from === to && was < at) at -= 1;
  if (from === to && was === at) return false;
  from.splice(was, 1);
  to.splice(at, 0, hit.node);
  if (parent) parent.collapsed = false;
  return true;
}

/** Take a goal out of its branch: it becomes the step right after the goal that held it. */
export function liftGoal(plan, id) {
  const parent = find(plan, id)?.parent;
  if (!parent) return false;
  const outer = find(plan, parent.id);
  return placeGoal(plan, id, outer.parent?.id ?? null, siblings(plan, parent.id).indexOf(parent) + 1);
}

/** Set a goal's status the way a person does: done stamps the time, anything else clears it. */
export function setStatus(node, status, now = Date.now()) {
  node.status = status;
  node.completedAt = status === 'done' ? node.completedAt || now : null;
}
