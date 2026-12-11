'use strict';
/*
 * Revising one branch of a plan that already exists — the engine's `goals.expand` and
 * `goals.repair` (integra_runtime/planning.py). The plan goes to the engine in its own shape
 * (branches and goals, days from today); only the branch the person pointed at is written, and the
 * reply is merged into the plan **as it stands when the reply arrives**, so an edit made while the
 * engine was thinking — another branch, a canvas position — is still there afterwards. A change to
 * the very branch being rewritten is refused rather than overwritten, because the reply replaces
 * that branch whole.
 *
 * A goal the model keeps keeps its id, and with it everything the person put on it: completion,
 * notes, ordering, attachments and the problem sets and attempts on it. Identity is the id the
 * reply names first, a title only where the branch has exactly one goal still answering to it, and
 * each stored goal is claimed once — two goals with the same title stay two goals.
 */
const { walk } = require('./store');

const LONG = { timeout: 5 * 60000 };
const PAD = (n) => String(n).padStart(2, '0');
const day = (date) => `${date.getFullYear()}-${PAD(date.getMonth() + 1)}-${PAD(date.getDate())}`;
const normal = (title) => String(title || '').trim().toLowerCase();
const validId = (id) => /^[a-z0-9]{4,16}$/.test(String(id || ''));

/** Whole days from `today` to a stored `due` (the engine's `offset_days`). */
function dueToOffset(due, today) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(due || ''));
  if (!match) return 0;
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.max(0, Math.round((at - today) / 86400000));
}

/** The engine's `offset_days` as the stored `due` date. */
function offsetToDue(offset, today) {
  const at = new Date(today);
  at.setDate(at.getDate() + (Number.isFinite(offset) ? offset : 0));
  return day(at);
}

/** How far the plan already reaches, so an expanded branch keeps the plan's own horizon. */
function horizonOf(plan, today) {
  let far = 0;
  for (const { node } of walk(plan.children)) if (node.due) far = Math.max(far, dueToOffset(node.due, today));
  return Math.max(30, Math.min(3650, far || 90));
}

function nodeToEngine(node, today) {
  return { id: node.id, title: node.title, detail: node.detail || '', kind: node.kind,
    offset_days: dueToOffset(node.due, today), sources: node.sources || [], depends_on: [],
    children: (node.children || []).map((child) => nodeToEngine(child, today)) };
}

/** The stored plan as the engine reads it: ids kept so the reply names the same branch. */
function toEngine(plan, today) {
  return { title: plan.title || '', summary: plan.summary || '', revision: 0, branches: (plan.children || []).map((branch) => ({
    id: branch.id, title: branch.title || '', summary: branch.detail || '',
    goals: (branch.children || []).map((node) => nodeToEngine(node, today)) })) };
}

/**
 * What a person owns on a goal — the fields `cleanNode` would otherwise take from the reply. A
 * revision writes the title, the detail, the kind, the due date and the shape of the children; it
 * does not get to un-complete a goal, empty its note or drop its attachments.
 *
 * `set`, `spare` and `attempts` are absent on purpose: the store already carries those over by id.
 */
const PERSONAL = ['status', 'note', 'ordered', 'collapsed', 'sources', 'completedAt', 'materials'];

/**
 * Which stored goal an engine goal *is*: the node it keeps, `{ id }` for an id the reply names that
 * the branch never had, or null for a goal the store should give a new id.
 *
 * Every id the reply names is reserved first, over the whole reply, so a title can never take a goal
 * the reply kept explicitly — whichever order the reply lists its goals in. A title is then used
 * only where exactly one stored goal still answers to it, and every stored goal is claimed once, so
 * two goals with the same title stay two goals.
 */
function matcher(branch, goals) {
  const byId = new Map();
  const byTitle = new Map();
  for (const { node } of walk(branch.children || [])) {
    byId.set(node.id, node);
    const key = normal(node.title);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(node);
  }
  const reserved = new Set();
  for (const goal of engineGoals(goals)) {
    const named = byId.get(goal.id);
    if (named) reserved.add(named.id);
  }
  const claimed = new Set();
  return (goal) => {
    const named = byId.get(goal.id);
    if (named && !claimed.has(named.id)) { claimed.add(named.id); return { node: named }; }
    const free = (byTitle.get(normal(goal.title)) || [])
      .filter((node) => !claimed.has(node.id) && !reserved.has(node.id));
    if (free.length === 1) { claimed.add(free[0].id); return { node: free[0] }; }
    if (!validId(goal.id) || claimed.has(String(goal.id))) return null;
    claimed.add(String(goal.id));
    return { id: String(goal.id) };
  };
}

/** Every goal in an engine reply, depth first. */
function* engineGoals(goals) {
  for (const goal of goals || []) { yield goal; yield* engineGoals(goal.children); }
}

/** An engine goal as the page stores it; `match` finds the stored goal it is, if the model kept it. */
function goalToStored(goal, today, match) {
  const found = match(goal);
  const node = { title: goal.title, detail: goal.detail || '', kind: goal.kind,
    due: offsetToDue(goal.offset_days, today), status: 'open', note: '', ordered: false, collapsed: false,
    sources: Array.isArray(goal.sources) ? goal.sources : [], completedAt: null, materials: [],
    children: (goal.children || []).map((child) => goalToStored(child, today, match)) };
  if (found?.node) {
    node.id = found.node.id;
    for (const field of PERSONAL) if (found.node[field] !== undefined) node[field] = structuredClone(found.node[field]);
    if (!node.sources.length) node.sources = structuredClone(found.node.sources || []);
  } else if (found?.id) node.id = found.id;
  // No id at all: the store assigns one, as for any page-written goal
  return node;
}

/** Replace only `branchId`'s goals in `plan` (a clone), leaving everything else untouched. */
function merge(plan, branchId, enginePlan, today) {
  const branch = (plan.children || []).find((b) => b.id === branchId);
  const written = (enginePlan?.branches || []).find((b) => b.id === branchId);
  if (!branch) throw new Error('That branch no longer exists');
  if (!written) throw new Error('The engine did not write that branch');
  const match = matcher(branch, written.goals || []);
  branch.children = (written.goals || []).map((goal) => goalToStored(goal, today, match));
  return plan;
}

function branchPlanning({ engine, store }) {
  const tails = new Map(); // plan id -> the revision tail in flight, so two never interleave

  /** One plan's read-check-merge-save at a time: two replies answered together must not both save. */
  function tail(planId, work) {
    const run = (tails.get(planId) || Promise.resolve()).then(work, work);
    tails.set(planId, run.then(() => {}, () => {}));
    return run;
  }

  async function revise(op, planId, branchId, extra, progress = () => {}) {
    const plan = await store.raw(planId);
    if (plan.mode !== 'ai') throw new Error('Expanding or repairing a branch belongs to plans written with AI');
    const branch = (plan.children || []).find((b) => b.id === branchId);
    if (!branch) throw new Error('That branch no longer exists');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sources = await store.material(planId);
    const horizon = Math.min(3650, Math.max(1, Number.parseInt(extra.horizon, 10) || horizonOf(plan, today)));
    const asSent = structuredClone(branch); // the branch the engine is shown, to tell a conflict from an edit elsewhere
    progress(op === 'goals.repair' ? 'Rewriting this branch…' : 'Writing this branch…');
    const reply = await engine.request(op, {
      plan: toEngine(plan, today), node: branchId, request: plan.request || plan.title,
      sources, today: day(today), horizon_days: horizon,
      ...(extra.problem ? { problem: String(extra.problem).slice(0, 4000) } : {}),
      ...(extra.problemSets === true ? { problem_sets: true } : {}),
    }, LONG);
    // The person may have edited the plan while the engine was thinking, and a second revision of
    // the same plan may have been answered in the same moment. The reply replaces this branch whole,
    // so a change to *this* branch is refused rather than overwritten, and anything else is kept by
    // merging into the plan as it stands now rather than the copy that was sent.
    await tail(planId, async () => {
      await store.revise(planId, (latest) => {
        const now = (latest.children || []).find((b) => b.id === branchId);
        if (!now) throw new Error('That branch no longer exists');
        if (JSON.stringify(now) !== JSON.stringify(asSent)) {
          throw new Error('That branch changed while the engine was writing it; nothing was saved — try again');
        }
        return merge(latest, branchId, reply.plan, today);
      });
    });
    return (await store.list()).find((p) => p.id === planId);
  }
  /**
   * Read a plan's goals against the sources it was written from — the engine's `goals.source_check`
   * (`integra_runtime/grounding.py`). No model is called: the engine reads each goal's detail
   * against the material with its own local entailment model and returns a report whose status is
   * `unchecked` / `unresolved` / `no_unsupported_found` — **never** `verified`, so the page shows
   * the goals the sources do not ground as a question rather than a rejection. A plan with no
   * material has nothing to be read against, so the check is skipped and no notice is shown.
   */
  async function sourceCheck(planId) {
    const sources = await store.material(planId);
    if (!sources.length) return null;
    const plan = await store.raw(planId);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const reply = await engine.request('goals.source_check', { plan: toEngine(plan, today), sources }, LONG);
    return reply.grounding || null;
  }

  return {
    expand: (planId, branchId, options = {}, progress) => revise('goals.expand', planId, branchId, options, progress),
    repair: (planId, branchId, problem, options = {}, progress) => revise('goals.repair', planId, branchId, { ...options, problem }, progress),
    sourceCheck,
  };
}

module.exports = { branchPlanning, toEngine, merge };
