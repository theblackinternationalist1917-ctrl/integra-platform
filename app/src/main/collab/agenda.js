'use strict';
/*
 * The plans and reminders a shared vault carries: two more maps in its index document, so they
 * travel the way its file list does — encrypted, signed by whoever wrote them, checked by every
 * member, frozen in lockdown, and kept on each Mac while Integra is closed.
 *
 *   plans       `p:<plan>`         the plan's settings, and the order of its top goals
 *               `n:<plan>:<goal>`  one goal: what it is, its date and status, its parent and the
 *                                  order of its own goals. One entry per goal, so two people
 *                                  ticking off different goals at once both keep their tick; one
 *                                  goal changed by two people at once keeps one of the changes.
 *   reminders   `<uuid>`           a line of text, a time, and who set it.
 *
 * What is one person's stays on their own Mac (goals/store.js): problem sets with their answer
 * keys and attempts, how goals are folded, and attachments from outside the vault.
 *
 * Every entry may come from another computer, so it is size-checked as it arrives
 * (`validateAgenda`, from indexPermissions.js) and rebuilt field by field when read.
 */
const Y = require('yjs');
const { cleanPath } = require('./paths');

const PLANS = 'plans';
const REMINDERS = 'reminders';
const ID = /^[a-z0-9]{4,16}$/;
const PLAN_KEY = /^p:([a-z0-9]{4,16})$/;
const GOAL_KEY = /^n:([a-z0-9]{4,16}):([a-z0-9]{4,16})$/;
const REMINDER_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DUE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const KINDS = ['task', 'milestone', 'problems', 'frame'];
const STATUSES = ['open', 'done', 'failed'];

const MAX_PLAN_ENTRIES = 20000;
const MAX_REMINDERS = 1000;
const ENTRY_BYTES = 96 * 1024;
const AGENDA_BYTES = 4 * 1024 * 1024;

const text = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : '');
const time = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : null);
const ids = (value, limit) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && ID.test(id)).slice(0, limit) : []);
const entries = (doc, name) => (doc.share.has(name) ? [...doc.getMap(name).entries()] : []);

/** An entry's size as stored, or a throw for anything but a plain object. */
function sizeOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Y.AbstractType) throw new Error('Invalid shared plan or reminder');
  return Buffer.byteLength(JSON.stringify(value));
}

// --- what arrives ---------------------------------------------------------------------------------

/** Bounds a staged index's plans and reminders; in lockdown they may not change at all. */
// Checked at twice what a writer keeps (roomAfter): changes two members make at once to a nearly
// full vault must still be taken by both, or each would refuse the other's index changes from then on.
function validateAgenda(before, after, { locked = false } = {}) {
  let bytes = 0;
  const plans = entries(after, PLANS), reminders = entries(after, REMINDERS);
  if (plans.length > 2 * MAX_PLAN_ENTRIES || reminders.length > 2 * MAX_REMINDERS) throw new Error('Shared plans and reminders are full');
  for (const [key, value] of plans) {
    if (!PLAN_KEY.test(key) && !GOAL_KEY.test(key)) throw new Error('Invalid shared plan');
    const size = sizeOf(value);
    if (size > ENTRY_BYTES) throw new Error('A shared goal is too large');
    bytes += size;
  }
  for (const [key, value] of reminders) {
    if (!REMINDER_KEY.test(key)) throw new Error('Invalid shared reminder');
    const size = sizeOf(value);
    if (size > 4096) throw new Error('A shared reminder is too large');
    bytes += size;
  }
  if (bytes > 2 * AGENDA_BYTES) throw new Error('Shared plans and reminders are full');
  if (locked && snapshot(before) !== snapshot(after)) throw new Error('The shared vault is locked');
}

function snapshot(doc) {
  const sorted = (name) => entries(doc, name).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([sorted(PLANS), sorted(REMINDERS)]);
}

// --- plans: reading -------------------------------------------------------------------------------

function cleanHeader(raw) {
  const remind = Array.isArray(raw.remind) ? raw.remind.filter((m) => Number.isInteger(m) && m >= 0 && m <= 43200) : [];
  return {
    title: text(raw.title, 200).trim() || 'Untitled plan',
    summary: text(raw.summary, 2000),
    mode: raw.mode === 'ai' ? 'ai' : 'manual',
    offline: raw.offline === true,
    points: raw.points === true,
    passMark: Number.isInteger(raw.passMark) ? Math.min(100, Math.max(10, raw.passMark)) : 70,
    remind: [...new Set(remind)].sort((a, b) => b - a).slice(0, 6),
    request: text(raw.request, 8000),
    created: time(raw.created) || 0,
    updated: time(raw.updated) || 0,
    sharedBy: text(raw.sharedBy, 40),
    roots: ids(raw.roots, 60),
    ...(raw.overview ? { overview: require('../boards/presentation').safeOverview(raw.overview) } : {}),
  };
}

function cleanGoal(raw) {
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'task';
  const status = kind === 'problems' ? 'open' : STATUSES.includes(raw.status) ? raw.status : 'open';
  const materials = [];
  for (const m of Array.isArray(raw.materials) ? raw.materials.slice(0, 50) : []) {
    const path = require('../boards/references').reference(m?.path) || cleanPath(m?.path);
    if (path && !materials.some((x) => x.path === path)) materials.push({ path, name: text(m.name, 200) || path.split('/').pop() });
  }
  return {
    title: text(raw.title, 200).trim() || 'Untitled goal',
    detail: text(raw.detail, 4000),
    kind,
    due: DUE.test(raw.due || '') ? raw.due : null,
    status,
    note: text(raw.note, 20000),
    ordered: raw.ordered === true,
    sources: Array.isArray(raw.sources) ? raw.sources.filter((s) => typeof s === 'string').map((s) => s.slice(0, 200)).slice(0, 40) : [],
    completedAt: status === 'done' ? time(raw.completedAt) : null,
    // Who marked it done, as they go by in the vault — a group plan says who finished what.
    doneBy: status === 'done' ? text(raw.doneBy, 40) : '',
    materials,
    parent: typeof raw.parent === 'string' && ID.test(raw.parent) ? raw.parent : null,
    children: ids(raw.children, 200),
    ...(raw.boardPosition ? { boardPosition: raw.boardPosition } : {}),
    ...(Array.isArray(raw.boardLinks) ? { boardLinks: ids(raw.boardLinks, 1000) } : {}),
  };
}

/**
 * Every plan the vault holds, as goals/store.js keeps a plan — less the parts that are each
 * person's own. A goal whose parent is gone (removed while someone added under it) moves to the
 * top; one its parent's list missed (both changed at once) follows the ones listed.
 */
function readPlans(doc, { root = '' } = {}) {
  const heads = new Map(), goals = new Map();
  for (const [key, raw] of entries(doc, PLANS)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    let m;
    if ((m = PLAN_KEY.exec(key))) heads.set(m[1], cleanHeader(raw));
    else if ((m = GOAL_KEY.exec(key))) {
      if (!goals.has(m[1])) goals.set(m[1], new Map());
      goals.get(m[1]).set(m[2], cleanGoal(raw));
    }
  }
  const plans = [];
  for (const [id, head] of heads) {
    const nodes = goals.get(id) || new Map();
    const parentOf = (goal) => (goal.parent && nodes.has(goal.parent) ? goal.parent : null);
    const placed = new Set();
    const childrenOf = (parent, order, limit) => {
      const mine = [...nodes].filter(([, g]) => parentOf(g) === parent).map(([gid]) => gid);
      const listed = order.filter((gid) => mine.includes(gid));
      return [...new Set([...listed, ...mine.filter((gid) => !listed.includes(gid)).sort()])].slice(0, limit);
    };
    const build = (gid, depth) => {
      placed.add(gid);
      const { parent, children, materials, ...goal } = nodes.get(gid);
      const kids = depth >= 8 ? [] : childrenOf(gid, children, 200).filter((k) => !placed.has(k));
      return {
        id: gid, ...goal, collapsed: false,
        materials: materials.map((m) => ({ ...m, vault: root })),
        set: null, spare: null, attempts: [],
        children: kids.map((k) => build(k, depth + 1)),
      };
    };
    const { roots, sharedBy, ...settings } = head;
    const plan = { id, ...settings, sources: [], sharedBy, children: childrenOf(null, roots, 60).map((gid) => build(gid, 0)) };
    if ([...nodes.values()].some(n => n.boardPosition || n.boardLinks)) plan.board = require('../boards/presentation').cleanBoard({
      positions: Object.fromEntries([...nodes].filter(([, n]) => n.boardPosition).map(([id, n]) => [id, n.boardPosition])),
      links: [...nodes].flatMap(([from, n]) => (n.boardLinks || []).map(to => ({ from, to }))),
    }, plan.children);
    plans.push(plan);
  }
  return plans;
}

// --- plans: writing -------------------------------------------------------------------------------

/** A material the vault can carry for everyone: in this vault, at a path members can have. */
const sharable = (m, root) => !m.external && m.vault === root && Boolean(require('../boards/references').reference(m.path) || cleanPath(m.path));

/** The entries a plan is stored as. Problem-set status and dates are left out: they are each person's. */
function planEntries(plan, { root = '', sharedBy = '' } = {}) {
  const out = new Map();
  out.set(`p:${plan.id}`, {
    title: plan.title, summary: plan.summary, mode: plan.mode, offline: plan.offline === true, points: plan.points === true,
    passMark: plan.passMark, remind: plan.remind, request: plan.request || '', created: plan.created, updated: plan.updated,
    sharedBy, roots: (plan.children || []).map((n) => n.id),
    ...(plan.overview ? { overview: plan.overview } : {}),
  });
  const visit = (nodes, parent) => {
    for (const n of nodes || []) {
      const problems = n.kind === 'problems';
      out.set(`n:${plan.id}:${n.id}`, {
        title: n.title, detail: n.detail, kind: n.kind, due: n.due, status: problems ? 'open' : n.status, note: n.note,
        ordered: n.ordered === true, sources: n.sources || [], completedAt: problems ? null : n.completedAt,
        doneBy: !problems && n.status === 'done' ? n.doneBy || '' : '',
        materials: (n.materials || []).filter((m) => sharable(m, root)).map(({ path, name }) => ({ path, name })),
        parent, children: (n.children || []).map((c) => c.id),
        ...(plan.board?.positions?.[n.id] ? { boardPosition: plan.board.positions[n.id] } : {}),
        ...(plan.board?.links.some(l => l.from === n.id) ? { boardLinks: plan.board.links.filter(l => l.from === n.id).map(l => l.to) } : {}),
      });
      visit(n.children, n.id);
    }
  };
  visit(plan.children, null);
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Bytes the agenda would hold after `changes` (key → value, or undefined to delete). */
function roomAfter(doc, name, changes) {
  let bytes = 0;
  // Plan keys (`p:`, `n:`) and reminder ids never coincide, so one set of changes covers both maps.
  for (const [key, value] of [...entries(doc, PLANS), ...entries(doc, REMINDERS)]) if (!changes.has(key)) bytes += sizeOf(value);
  for (const value of changes.values()) {
    if (value === undefined) continue;
    const size = sizeOf(value);
    if (size > (name === PLANS ? ENTRY_BYTES : 4096)) throw new Error(name === PLANS ? 'A goal is too long to share — shorten its note' : 'This reminder is too long');
    bytes += size;
  }
  if (bytes > AGENDA_BYTES) throw new Error('This vault holds as many shared plans and reminders as it can — remove some first');
  const count = entries(doc, name).filter(([key]) => !changes.has(key)).length + [...changes.values()].filter((v) => v !== undefined).length;
  if (count > (name === PLANS ? MAX_PLAN_ENTRIES : MAX_REMINDERS)) throw new Error('This vault holds as many shared plans and reminders as it can — remove some first');
}

/**
 * Writes only what this writer changed. `base` is the plan as this writer last saw it (the copy
 * its page was given): a goal unchanged since then keeps whatever the vault now holds — a member's
 * tick or rename made meanwhile is not undone by a page that had not caught up — and a goal is
 * removed only if the writer saw it and dropped it, never one a member added since. With no
 * `base`, everything that differs is written.
 *
 * A save that changes nothing everyone sees (a problem set taken, a goal folded) writes nothing,
 * and `guard` — which throws when this Mac may not write, as in lockdown — is asked only when
 * something would.
 */
function writePlan(doc, plan, { guard = () => {}, base = null, ...options } = {}) {
  if (!ID.test(plan?.id || '')) throw new Error('Invalid plan');
  const map = doc.getMap(PLANS);
  const want = planEntries(plan, options);
  const seen = base ? planEntries(base, options) : null;
  const changes = new Map();
  const head = `p:${plan.id}`;
  // Who finished a goal and when the plan was saved are stamped, not edited: compared without them.
  const plain = (v) => v && { ...v, doneBy: undefined, updated: undefined };
  for (const [key, value] of want) {
    if (seen?.has(key) && same(plain(seen.get(key)), plain(value))) continue;
    if (!same(plain(map.get(key)), plain(value))) changes.set(key, value);
  }
  for (const key of map.keys()) {
    const m = GOAL_KEY.exec(key);
    // A goal of this plan it dropped, or one left behind by a plan removed meanwhile.
    if (m && ((m[1] === plan.id && !want.has(key) && (!seen || seen.has(key))) || !map.has(`p:${m[1]}`))) changes.set(key, undefined);
  }
  if (!changes.size) return false;
  guard();
  // The newest save time rides along on the plan's settings as the vault holds them.
  if (!changes.has(head)) changes.set(head, map.get(head) ? { ...map.get(head), updated: want.get(head).updated } : want.get(head));
  roomAfter(doc, PLANS, changes);
  doc.transact(() => {
    for (const [key, value] of changes) if (value === undefined) map.delete(key); else map.set(key, value);
  }, 'local');
  return true;
}

/**
 * Before a save: who marked each done goal done. A goal already done keeps its name; one done in
 * this save gets `alias`. Also the plan's `sharedBy`, which only sharing it sets.
 */
function stamp(doc, plan, alias) {
  const map = doc.getMap(PLANS);
  const visit = (nodes) => {
    for (const n of nodes || []) {
      const before = map.get(`n:${plan.id}:${n.id}`);
      n.doneBy = n.status !== 'done' ? '' : before?.status === 'done' ? text(before.doneBy, 40) : alias;
      visit(n.children);
    }
  };
  visit(plan.children);
  return text(map.get(`p:${plan.id}`)?.sharedBy, 40);
}

function deletePlan(doc, planId) {
  const map = doc.getMap(PLANS);
  const keys = [...map.keys()].filter((key) => key === `p:${planId}` || key.startsWith(`n:${planId}:`));
  if (!keys.length) return false;
  doc.transact(() => { for (const key of keys) map.delete(key); }, 'local');
  return true;
}

/** Plans and reminders into a fresh index (a permission checkpoint), so a policy change keeps them. */
function copyAgenda(from, to) {
  for (const name of [PLANS, REMINDERS]) {
    for (const [key, value] of entries(from, name)) {
      const valid = name === PLANS ? PLAN_KEY.test(key) || GOAL_KEY.test(key) : REMINDER_KEY.test(key);
      if (valid && value && typeof value === 'object' && !(value instanceof Y.AbstractType)) to.getMap(name).set(key, value);
    }
  }
}

const hasPlan = (doc, planId) => doc.share.has(PLANS) && doc.getMap(PLANS).has(`p:${planId}`);

// --- reminders ------------------------------------------------------------------------------------

function readReminders(doc) {
  const out = [];
  for (const [id, raw] of entries(doc, REMINDERS)) {
    if (!REMINDER_KEY.test(id) || !raw || typeof raw !== 'object') continue;
    const at = time(raw.at), clean = text(raw.text, 500).replace(/\s+/g, ' ').trim();
    if (!at || !clean) continue;
    out.push({ id, text: clean, at, by: text(raw.by, 40), createdAt: time(raw.createdAt) || 0 });
  }
  return out;
}

function writeReminder(doc, { id, text: line, at, by, createdAt }) {
  if (!REMINDER_KEY.test(id)) throw new Error('Invalid reminder');
  const value = { text: line, at, by: by || '', createdAt };
  roomAfter(doc, REMINDERS, new Map([[id, value]]));
  doc.transact(() => doc.getMap(REMINDERS).set(id, value), 'local');
}

/** Removes reminders by id; returns how many there were. */
function deleteReminders(doc, list) {
  const map = doc.getMap(REMINDERS);
  const gone = list.filter((id) => map.has(id));
  if (gone.length) doc.transact(() => { for (const id of gone) map.delete(id); }, 'local');
  return gone.length;
}

module.exports = {
  PLANS, REMINDERS, validateAgenda, copyAgenda, readPlans, planEntries, writePlan, stamp, deletePlan, hasPlan, sharable,
  readReminders, writeReminder, deleteReminders, ENTRY_BYTES, AGENDA_BYTES,
};
