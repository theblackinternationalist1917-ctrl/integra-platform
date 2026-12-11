'use strict';
/*
 * Goal plans, kept app-wide in Application Support/Integra/goals/ — not in a vault, because a
 * goal is the person's, whichever vault is open (or none), and its reminders have to fire
 * regardless.
 *
 *   plans/<id>.json      one plan: its settings and its tree of goals
 *   material/<id>.json   the text a plan was made from, for problem sets written later
 *   removed/             deleted plans, kept (a plan is weeks of someone's notes)
 *   state.json           which reminders have been sent
 *   shared/<id>.json     this person's own parts of a plan shared through a shared vault
 *                        (sharedPlans.js); the rest of that plan lives in the vault
 *
 * The page saves whole plans, but two things are only ever written here: a problem set (its
 * answer key never reaches the page before an attempt) and the attempts at it. A save from the
 * page keeps both from the stored copy, so the page can neither see a key nor grade itself.
 *
 * Every write is a temp file renamed over the old one, and writes go one at a time.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const sharedParts = require('./sharedPlans');
const { cleanCanvas } = require('./canvas');
const { planEntries } = require('../collab/agenda');
const appFiles = require('../appFiles');
const unlessLocked = (value) => (error) => { if (error?.code === 'locked') throw error; return value; };

const KINDS = ['task', 'milestone', 'problems', 'frame'];
const STATUSES = ['open', 'done', 'failed'];
const DUE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const DEFAULT_REMIND = [1440, 60, 0];

const newId = () => crypto.randomBytes(5).toString('hex');
const text = (value, limit) => (typeof value === 'string' ? value : '').slice(0, limit);

/** When a due value falls due: a date alone means the end of that day, local time. */
function deadline(due) {
  if (!due || !DUE.test(due)) return null;
  const [date, time] = due.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time ? time.split(':').map(Number) : [23, 59];
  return new Date(y, m - 1, d, hh, mm, time ? 0 : 59).getTime();
}

/** Every goal in a plan, depth first, with its parent. */
function* walk(nodes, parent = null) {
  for (const node of nodes || []) { yield { node, parent }; yield* walk(node.children, node); }
}

/** Chosen files as paths inside the vault; anything outside it is counted and left out. */
function insideVault(root, files) {
  const paths = [];
  let outside = 0;
  for (const file of files) {
    const rel = path.relative(root, file);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) outside += 1;
    else paths.push(rel.split(path.sep).join('/'));
  }
  return { paths, outside };
}

/**
 * What is attached to a goal. Vault content: its vault root and path, set by the page. A file from
 * anywhere else (`external`): only ever added here, from the file picker (`attachExternal`) — the
 * page can keep or remove one, never add one, since clicking it opens it in its default app.
 */
function materials(list, stored = []) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const m of list.slice(0, 50)) {
    if (m?.external) {
      const kept = stored.find((s) => s.external && s.path === m.path);
      if (kept && !seen.has(kept.path)) { seen.add(kept.path); out.push(kept); }
      continue;
    }
    if (!m || typeof m.path !== 'string' || !m.path || m.path.length > (require('../boards/references').reference(m.path) ? 2000 : 1024) || m.path.startsWith('/') || m.path.split('/').includes('..')) continue;
    const key = `${m.vault}\n${m.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: m.path, name: text(m.name, 200) || m.path.split('/').pop(), vault: text(m.vault, 1024) });
  }
  return out;
}

function cleanNode(input, stored, depth = 0) {
  if (depth > 8) throw new Error('Goals nest at most eight deep');
  const kind = KINDS.includes(input.kind) ? input.kind : 'task';
  const node = {
    id: /^[a-z0-9]{4,16}$/.test(input.id || '') ? input.id : newId(),
    title: text(input.title, 200).trim() || 'Untitled goal',
    detail: text(input.detail, 4000),
    kind,
    due: kind !== 'frame' && DUE.test(input.due || '') ? input.due : null,
    status: STATUSES.includes(input.status) ? input.status : 'open',
    note: text(input.note, 20000),
    ordered: input.ordered === true,
    collapsed: input.collapsed === true,
    sources: Array.isArray(input.sources) ? input.sources.filter((s) => typeof s === 'string').slice(0, 40) : [],
    completedAt: Number.isFinite(input.completedAt) ? input.completedAt : null,
    materials: [],
    children: [],
  };
  const before = stored.get(node.id);
  node.materials = materials(input.materials, before?.materials);
  // Graded, not declared: a problem set's status and history are the grader's.
  node.set = before?.set || null;
  // A spare set, written ahead for a retake with no AI at hand (offline plans). Never shown.
  node.spare = before?.spare || null;
  node.attempts = before?.attempts || [];
  if (kind === 'problems' && before) { node.status = before.status; node.completedAt = before.completedAt; }
  if (node.status === 'done' && !node.completedAt) node.completedAt = Date.now();
  if (node.status !== 'done') node.completedAt = null;
  node.children = (Array.isArray(input.children) ? input.children : []).slice(0, 200)
    .map((child) => cleanNode(child, stored, depth + 1));
  return node;
}

function cleanPlan(input, stored) {
  const nodes = new Map([...walk(stored?.children)].map(({ node }) => [node.id, node]));
  const remind = Array.isArray(input.remind) ? input.remind.filter((m) => Number.isInteger(m) && m >= 0 && m <= 43200) : null;
  const plan = {
    id: stored?.id || newId(),
    ...(stored?.planningCheckpoint ? { planningCheckpoint: stored.planningCheckpoint } : {}),
    title: text(input.title, 200).trim() || 'Untitled plan',
    summary: text(input.summary, 2000),
    mode: stored?.mode || (input.mode === 'ai' ? 'ai' : 'manual'),
    // Every problem set written when the plan was, and graded here: usable with no AI at all.
    offline: stored ? stored.offline === true : input.offline === true,
    points: input.points === true,
    passMark: Number.isInteger(input.passMark) ? Math.min(100, Math.max(10, input.passMark)) : 70,
    remind: remind ? [...new Set(remind)].sort((a, b) => b - a).slice(0, 6) : DEFAULT_REMIND,
    request: stored?.request || text(input.request, 8000),
    sources: stored?.sources || [],
    created: stored?.created || Date.now(),
    updated: Date.now(),
    children: (Array.isArray(input.children) ? input.children : []).slice(0, 60).map((n) => cleanNode(n, nodes)),
  };
  plan.canvas = cleanCanvas(input.canvas, plan.children);
  if (input.board || stored?.board) plan.board = require('../boards/presentation').cleanBoard(input.board || stored.board, plan.children);
  if (input.overview || stored?.overview) plan.overview = require('../boards/presentation').overview(input.overview || stored.overview);
  return plan;
}

/** What the page sees: everything but an unanswered set's key. */
function publicPlan(plan) {
  const copy = structuredClone(plan);
  delete copy.planningCheckpoint;
  for (const { node } of walk(copy.children)) {
    if (node.set) node.set.problems = node.set.problems.map(({ id, type, prompt, choices }) => ({ id, type, prompt, choices }));
    node.hasSpare = Boolean(node.spare);
    delete node.spare;
  }
  return copy;
}

class GoalStore {
  constructor(base) {
    this.dir = path.join(base, 'goals');
    this.plans = null;
    this.state = { sent: {} };
    this.queue = Promise.resolve();
    this.mutations = Promise.resolve();
    this.personal = new Map(); // shared plan id -> this person's parts (sharedPlans.js)
    this.source = null; // shared vaults' plans (sharedAgenda.js), once collab is up
    this.seen = new Map(); // shared plan id -> the copy the page was last given, or last saved
    this.onDrift = () => {}; // the page's copy of a shared plan is behind the vault's
  }

  /** Where shared plans come from: `{ plans(), save(vaultId, plan), remove(vaultId, id) }`. */
  useShared(source) { this.source = source; }

  /** Plans shared through shared vaults running on this Mac, with this person's parts joined in. */
  sharedPlans() {
    if (!this.source) return [];
    return this.source.plans().map(({ plan, vault }) => sharedParts.join(plan, this.personal.get(plan.id), vault));
  }

  async load() {
    if (this.plans) return this.plans;
    const plans = new Map();
    const names = await appFiles.list(path.join(this.dir, 'plans')).catch(unlessLocked([]));
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      try {
        const plan = JSON.parse(await appFiles.readText(path.join(this.dir, 'plans', name)));
        if (plan?.id) plans.set(plan.id, plan);
      } catch (error) { unlessLocked()(error); /* a damaged file is skipped, not fatal; it stays on disk */ }
    }
    // Unreadable files are kept aside (jsonFile.js): saving over them would lose which reminders went
    // out, or one person's problem sets and attempts on a shared plan.
    const object = { valid: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) };
    this.state = { sent: {}, ...await appFiles.readJson(path.join(this.dir, 'state.json'), () => ({}), object).catch(unlessLocked({})) };
    for (const name of (await appFiles.list(path.join(this.dir, 'shared')).catch(unlessLocked([]))).filter((n) => /^[a-z0-9]{4,16}\.json$/.test(n))) {
      const parts = await appFiles.readJson(path.join(this.dir, 'shared', name), () => null, object).catch(unlessLocked(null));
      if (parts) this.personal.set(name.slice(0, -5), parts);
    }
    this.plans = plans;
    return plans;
  }

  /** One write at a time, each a temp file renamed into place. */
  write(file, value) {
    const run = () => appFiles.writeText(file, JSON.stringify(value, null, 1));
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async list() {
    const plans = [...(await this.load()).values(), ...this.sharedPlans()].sort((a, b) => b.updated - a.updated);
    const out = plans.map(publicPlan);
    for (const p of out) if (p.shared) this.seen.set(p.id, structuredClone(p));
    return out;
  }

  async raw(id) {
    const plan = (await this.load()).get(id) || this.sharedPlans().find((p) => p.id === id);
    if (!plan) throw new Error('That plan no longer exists');
    return plan;
  }

  /** Serialize plan mutations, including the reads they depend on, separately from file writes. */
  #mutate(change) {
    const result = this.mutations.then(change, change);
    this.mutations = result.then(() => {}, () => {});
    return result;
  }

  installCheckpoint(key, input, guard = () => {}) { return this.#mutate(() => require('./checkpointInstall').install(this, key, input, guard, cleanPlan, publicPlan)); }

  /** Create or replace a plan from the page's copy. */
  save(input) { return this.#mutate(() => this.#save(input)); }

  async #save(input) {
    if (!input || typeof input !== 'object') throw new Error('Nothing to save');
    const stored = input.id ? await this.raw(input.id).catch(() => null) : null;
    const plan = cleanPlan(input, stored);
    if (stored?.shared) plan.shared = stored.shared;
    // A shared plan: only what the page changed since it was given its copy is written.
    await this.put(plan, plan.shared ? this.seen.get(plan.id) || null : null);
    const saved = publicPlan(plan);
    if (plan.shared) {
      this.seen.set(plan.id, structuredClone(saved));
      // The vault holds something the page has not got (a member's change kept): it is told.
      const now = this.sharedPlans().find((p) => p.id === plan.id);
      // Compared as the vault stores them: personal parts, order of attachments and stamps aside.
      const plain = (p) => JSON.stringify([...planEntries(p, { root: plan.shared.root })], (k, v) => (k === 'doneBy' || k === 'updated' || k === 'sharedBy' ? undefined : v));
      if (now && plain(now) !== plain(plan)) this.onDrift();
    }
    return saved;
  }

  /**
   * Apply a synchronous revision against the current plan. For a private plan, reading, checking,
   * cleaning and publishing the new in-memory value share one synchronous section. Calling save()
   * after raw() would yield twice and could replace a page save made between those calls.
   * Shared plans use the existing source's base-aware merge and permission checks.
   */
  revise(id, change) { return this.#mutate(() => this.#revise(id, change)); }

  async #revise(id, change) {
    const plans = await this.load();
    const stored = plans.get(id) || this.sharedPlans().find((p) => p.id === id);
    if (!stored) throw new Error('That plan no longer exists');
    const input = change(structuredClone(stored));
    if (input?.then) throw new Error('A plan revision must be synchronous');
    const plan = cleanPlan(input, stored);
    if (stored.shared) {
      plan.shared = stored.shared;
      await this.put(plan, structuredClone(stored));
    } else {
      plans.set(id, plan);
      await this.write(path.join(this.dir, 'plans', `${id}.json`), plan);
    }
    return publicPlan(plan);
  }

  /** `base`, for a shared plan: the copy the change was made to (sharedAgenda.save). */
  async put(plan, base = null) {
    plan.updated = Date.now();
    if (plan.shared) {
      // The vault's copy first: a locked vault refuses a change to it before anything is kept here.
      await this.source.save(plan.shared.vault, plan, { base });
      await this.#putPersonal(plan);
      return;
    }
    (await this.load()).set(plan.id, plan);
    await this.write(path.join(this.dir, 'plans', `${plan.id}.json`), plan);
  }

  /** Change a stored plan in place — for the grader and the reminders, never the page. */
  update(id, change) { return this.#mutate(() => this.#update(id, change)); }

  async #update(id, change) {
    const plan = await this.raw(id);
    const base = plan.shared ? structuredClone(plan) : null;
    const result = await change(plan);
    await this.put(plan, base);
    return result;
  }

  /** Files picked from outside the vault, attached to a goal. Returns how many were new. */
  async attachExternal(planId, nodeId, files) {
    return this.update(planId, (plan) => {
      const node = [...walk(plan.children)].find((hit) => hit.node.id === nodeId)?.node;
      if (!node) throw new Error('That goal no longer exists');
      node.materials = node.materials || [];
      let added = 0;
      for (const file of files) {
        if (node.materials.length >= 50 || node.materials.some((m) => m.external && m.path === file)) continue;
        node.materials.push({ path: file, name: path.basename(file), external: true });
        added += 1;
      }
      return added;
    });
  }

  async #putPersonal(plan) {
    const mine = sharedParts.personal(plan);
    this.personal.set(plan.id, mine);
    await this.write(path.join(this.dir, 'shared', `${plan.id}.json`), mine);
  }

  /**
   * A plan of this person's moved into a shared vault: everyone there sees it from now on. Their
   * own parts (problem sets, attempts, outside files) stay here; the private copy goes to removed/.
   */
  share(id, vault) { return this.#mutate(() => this.#share(id, vault)); }

  async #share(id, vault) {
    const plans = await this.load();
    const plan = plans.get(id);
    if (!plan) throw new Error('That plan no longer exists');
    const moved = { ...structuredClone(plan), shared: { vault: vault.id, name: vault.name, root: vault.root } };
    await this.source.save(vault.id, moved, { share: true });
    await this.#putPersonal(moved);
    await this.#retire(id);
    return publicPlan(this.sharedPlans().find((p) => p.id === id) || moved);
  }

  remove(id) { return this.#mutate(() => this.#remove(id)); }

  async #remove(id) {
    const plans = await this.load();
    const shared = !plans.has(id) && this.sharedPlans().find((p) => p.id === id);
    if (shared) {
      // Removed for everyone in the vault; this person's attempts are kept, like a removed plan.
      await this.source.remove(shared.shared.vault, id);
      await this.queue;
      await appFiles.move(path.join(this.dir, 'shared', `${id}.json`), path.join(this.dir, 'removed', `${id}-shared-${Date.now()}.json`)).catch(() => {});
      this.personal.delete(id);
      return true;
    }
    return this.#retire(id);
  }

  async #retire(id) {
    const plans = await this.load();
    if (!plans.has(id)) return false;
    plans.delete(id);
    await this.queue;
    const from = path.join(this.dir, 'plans', `${id}.json`);
    await appFiles.move(from, path.join(this.dir, 'removed', `${id}-${Date.now()}.json`)).catch(() => {});
    return true;
  }

  async saveMaterial(id, sources) {
    await this.write(path.join(this.dir, 'material', `${id}.json`), sources);
  }

  async material(id) {
    try { return JSON.parse(await appFiles.readText(path.join(this.dir, 'material', `${id}.json`))); } catch (error) { return unlessLocked([])(error); }
  }

  async markSent(keys) {
    for (const key of keys) this.state.sent[key] = Date.now();
    await this.write(path.join(this.dir, 'state.json'), this.state);
  }
}

/** Files chosen for a goal (picker or Finder): vault ones back to the page, the rest attached here. */
async function attachChosen(store, root, planId, nodeId, filePaths) {
  if (!filePaths.length) return { paths: [], external: 0, plan: null };
  const inside = root ? insideVault(root, filePaths).paths : [];
  const outside = root ? filePaths.filter((f) => !insideVault(root, [f]).paths.length) : filePaths;
  const external = outside.length ? await store.attachExternal(planId, nodeId, outside) : 0;
  const plan = external ? (await store.list()).find((p) => p.id === planId) : null;
  return { paths: inside, external, plan };
}

module.exports = { GoalStore, deadline, walk, publicPlan, cleanPlan, newId, insideVault, attachChosen, DEFAULT_REMIND };
