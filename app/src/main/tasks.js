'use strict';
/*
 * Durable assistant tasks: the one canonical store of what the assistant set out to do, what it
 * changed, and how each change ended. The engine reaches it with two host requests, `task.read` and
 * `task.journal` (engine/docs/RUNTIME_V2.md, tasks.py there owns the semantics); the journal rules
 * here are the same as `tasks.apply_entry`, so a Python host and this one keep identical records.
 *
 * One file per vault in the app's data folder (never in the vault), located through the private
 * identity registry (taskIdentity.js), which also adopts existing path-keyed stores. Every entry is written durably before the engine
 * hears back: an intent is on disk before its write is dispatched. A task found `running` when the
 * store is first opened belonged to a process that is gone, so it is `interrupted`.
 */
const path = require('node:path');
const changeSets = require('./journalChangeSets');
const children = require('./taskChildren');
const appFiles = require('./appFiles');

const { TaskIdentity } = require('./taskIdentity');
const SCHEMA = 2;
const STATES = ['running', 'waiting_for_review', 'interrupted', 'completed', 'incomplete', 'budget_exhausted', 'cancelled', 'failed'];
const ENTRIES = ['begin', 'intent', 'outcome', 'state', 'usage', 'proposal', 'decision', 'approval', 'steer', 'plan', 'limits', ...children.KINDS];
const KEEP = 200; // finished tasks kept per vault; unfinished ones are never pruned
const FINISHED = new Set(['completed', 'cancelled', 'failed']);
const clip = (value, n) => String(value ?? '').slice(0, n);

function newRecord(id, entry, at, extra) {
  return { schema: SCHEMA, id, objective: clip(entry.objective, 24000), criteria: entry.criteria || {}, budget: entry.budget || {},
    state: 'running', desired: 'run', assignments: [], actions: [],
    usage: { requests: 0, input_tokens: 0, output_tokens: 0, usd_known: 0, cost_complete: true },
    created: at, updated: at, ...extra };
}

/** One journal entry applied to a record (null before `begin`): [record, reply]. */
function applyEntry(record, id, entry, at, extra = {}) {
  const kind = entry?.type;
  if (!ENTRIES.includes(kind)) throw new Error('Unknown task entry');
  if (!record) {
    if (kind !== 'begin') throw new Error('Unknown task');
    record = newRecord(id, entry, at, extra);
  }
  if (children.KINDS.includes(kind)) { const reply = children.apply(record, entry, at); record.updated = at; return [record, reply]; }
  const found = record.assignments.find(a => a.id === entry.assignment);
  if (kind === 'begin') {
    if (!found) record.assignments.push({ id: entry.assignment, session: entry.session ?? null, request: clip(entry.request, 2000), started: at, ended: null, status: 'running' });
    record.state = 'running'; record.desired = 'run';
  } else if (kind === 'intent') {
    // Cancellation fences new dispatches: an intent for a stopped assignment is refused.
    if (!found || found.status === 'cancelled' || record.desired === 'cancel') { record.updated = at; return [record, { refused: 'cancelled' }]; }
    if (!record.actions.some(a => a.op_id === entry.op_id)) {
      record.actions.push({ op_id: String(entry.op_id), assignment: entry.assignment, kind: String(entry.kind), intent: entry.intent || {}, at, outcome: null });
    }
  } else if (kind === 'outcome') {
    const action = record.actions.find(a => a.op_id === entry.op_id);
    if (!action) throw new Error('Unknown operation');
    action.outcome = { ...(entry.outcome || {}), at };
    if (action.kind === 'vault.apply' && action.outcome.status === 'applied')
      record.unresolved_reviews = (record.unresolved_reviews || []).filter(p => p !== action.intent.path);
  } else if (kind === 'state') {
    if (!STATES.includes(entry.state)) throw new Error('Unknown task state');
    record.state = entry.state;
    if (entry.state === 'completed' && (record.steering || []).some(row => !(entry.steering_seen || []).includes(row.id))) record.state = 'incomplete';
    if (found?.status === 'running') { found.status = record.state; found.ended = at; }
    if (Array.isArray(entry.missing)) record.missing = entry.missing.slice(0, 200);
  } else if (kind === 'proposal') {
    changeSets.recordProposal(record, entry.proposal_id, entry.proposal);
    const proposals = record.proposals ||= {};
    for (const [id, old] of Object.entries(proposals)) if (old.path === entry.proposal.path) delete proposals[id];
    proposals[entry.proposal_id] = entry.proposal;
  } else if (kind === 'decision') {
    changeSets.recordDecision(record, entry.proposal_id, entry.status);
    const proposal = (record.proposals ||= {})[entry.proposal_id];
    delete record.proposals[entry.proposal_id];
    if (proposal) {
      record.unresolved_reviews = (record.unresolved_reviews || []).filter(p => p !== proposal.path);
      if (['rejected', 'refused'].includes(entry.status)) record.unresolved_reviews.push(proposal.path);
    }
    (record.decisions ||= {})[entry.proposal_id] = entry.status;
  } else if (kind === 'limits') {
    const limits = entry.budget;
    if (!limits || typeof limits !== 'object' || Array.isArray(limits) || Object.entries(limits).some(([k,v]) => !['max_requests','max_tokens','max_usd'].includes(k) || typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) throw new Error('Invalid child budget');
    if (record.desired !== 'run') throw new Error('This task was cancelled');
    for (const [k,v] of Object.entries(limits)) if (!(k in record.budget) || entry.extend === true) record.budget[k] = v;
    if (limits.max_requests && !record.request_chunk) record.request_chunk = limits.max_requests;
  } else if (kind === 'plan') {
    if (!Array.isArray(entry.steps) || entry.steps.length > 12 || entry.steps.some(s => !s || Object.keys(s).sort().join(',') !== 'state,title' || typeof s.title !== 'string' || !s.title.trim() || s.title.length > 300 || !['pending','running','completed','blocked'].includes(s.state))) throw new Error('Invalid task plan');
    if (record.desired !== 'run' || record.state !== 'running') throw new Error('This task is not running');
    record.plan = structuredClone(entry.steps);
  } else if (kind === 'steer') {
    if (typeof entry.message !== 'string' || !entry.message.trim() || entry.message.length > 4000) throw new Error('Give steering text of 1–4000 characters');
    if (record.desired !== 'run' || record.state !== 'running') throw new Error('This task is not running');
    if ((record.steering || []).length >= 20) throw new Error('This task has reached its limit of 20 directions');
    record.steering = [...(record.steering || []), { id: entry.id, message: entry.message.trim(), at }].slice(-20);
  } else if (kind === 'approval') {
    (record.approvals ||= {})[entry.binding] = entry.approved === true;
  } else {
    const usage = record.usage;
    if (entry.tokens_complete === false) usage.tokens_complete = false;
    for (const key of ['requests', 'input_tokens', 'output_tokens']) usage[key] += Math.trunc(Number(entry[key]) || 0);
    usage.usd_known = Math.round((usage.usd_known + (Number(entry.usd_known) || 0)) * 1e6) / 1e6;
    usage.cost_complete = usage.cost_complete && entry.cost_complete === true;
  }
  record.updated = at;
  return [record, { ok: true }];
}

function interrupt(record, at) {
  if (record.state !== 'running') return false;
  record.state = 'interrupted'; record.updated = at;
  for (const a of record.assignments) if (a.status === 'running') { a.status = 'interrupted'; a.ended = at; }
  return true;
}

class TaskStore {
  constructor(base) { this.base = base; this.loaded = new Map(); this.loading = new Map(); this.queue = new Map(); this.identity = new TaskIdentity(base); }
  file(root) { return this.identity.file(root); }

  async #data(root) {
    if (this.loaded.has(root)) return this.loaded.get(root);
    if (this.loading.has(root)) return this.loading.get(root);
    const load = this.#load(root); this.loading.set(root, load);
    try { return await load; } finally { this.loading.delete(root); }
  }
  async #load(root) {
    await this.identity.resolve(root);
    const data = await appFiles.readJson(this.file(root), () => ({ schema: SCHEMA, tasks: {} }),
      { valid: v => v && typeof v === 'object' && v.tasks && typeof v.tasks === 'object' });
    if ((data.schema || 0) > SCHEMA) throw new Error('The task store was written by a newer Integra');
    data.schema = SCHEMA;
    const at = Date.now(); let changed = false;
    for (const record of Object.values(data.tasks)) changed = interrupt(record, at) || changed;
    if (changed) await this.#save(root, data);
    this.loaded.set(root, data);
    return data;
  }
  async #save(root, data) {
    const finished = Object.values(data.tasks).filter(r => FINISHED.has(r.state)).sort((a, b) => b.updated - a.updated);
    for (const old of finished.slice(KEEP)) delete data.tasks[old.id];
    await appFiles.writeText(this.file(root), JSON.stringify(data));
  }
  /** One change at a time per vault, each on disk before the next starts. */
  #serial(root, work) {
    const run = (this.queue.get(root) || Promise.resolve()).then(work, work);
    this.queue.set(root, run.catch(() => {}));
    return run;
  }

  async relocate(root, previous) {
    await this.identity.resolve(root, previous); this.loaded.delete(root);
    return this.list(root);
  }
  async read(root, id) { await this.queue.get(root); return children.project(structuredClone((await this.#data(root)).tasks[id] ?? null)); }
  async list(root) {
    await this.queue.get(root);
    return Object.values((await this.#data(root)).tasks).sort((a, b) => b.updated - a.updated)
      .map(({ id, objective, state, created, updated, chat, missing, actions, criteria, children }) =>
        ({ id, objective: clip(objective, 300), state, created, updated, chat, missing, actions: actions.length,
          ...(criteria?.workflow_id ? { workflow_id: criteria.workflow_id } : {}),
          ...(children ? { children: Object.keys(children).length } : {}) }));
  }
  journal(root, id, entry, extra = {}) {
    return this.#serial(root, async () => {
      const data = await this.#data(root);
      const [record, reply] = applyEntry(structuredClone(data.tasks[id] ?? null), clip(id, 64), entry, Date.now(), { vault_root: root, ...extra });
      const next = { ...data, tasks: { ...data.tasks, [record.id]: record } };
      await this.#save(root, next); this.loaded.set(root, next);
      return reply;
    });
  }
  /** The person stopped the turn: no new intent for it is accepted. */
  cancel(root, id, assignment) {
    return this.#serial(root, async () => {
      const data = await this.#data(root), record = structuredClone(data.tasks[id]);
      if (!record) return false;
      record.desired = 'cancel'; record.updated = Date.now(); children.cancel(record, record.updated);
      for (const a of record.assignments) if ((a.id === assignment || !assignment) && a.status === 'running') { a.status = 'cancelled'; a.ended = record.updated; }
      const next = { ...data, tasks: { ...data.tasks, [id]: record } };
      await this.#save(root, next); this.loaded.set(root, next); return true;
    });
  }
  /** The engine went away mid-turn while the app stayed: its running task is interrupted. */
  interrupt(root, id) {
    return this.#serial(root, async () => {
      const data = await this.#data(root), record = structuredClone(data.tasks[id]);
      if (!record || !interrupt(record, Date.now())) return false;
      const next = { ...data, tasks: { ...data.tasks, [id]: record } };
      await this.#save(root, next); this.loaded.set(root, next); return true;
    });
  }
  /** Whether an operation of a task may still be dispatched (its assignment not stopped). */
  isFenced(root, id, op) {
    const record = this.loaded.get(root)?.tasks[id];
    if (!record) return true;
    const action = record.actions.find(a => a.op_id === op);
    const assignment = record.assignments.find(a => a.id === action?.assignment);
    return record.desired === 'cancel' || !action || !assignment || assignment.status === 'cancelled';
  }
  async fenced(root, id, op) { await this.#data(root); return this.isFenced(root, id, op); }
  /** The engine's two host requests. `extra` is what this process adds to a new record (the chat). */
  async handle(root, name, args, extra = {}) {
    const id = clip(args?.task_id, 64);
    if (!id) throw new Error('A task id is required');
    if (name === 'task.read') return { task: await this.read(root, id) };
    if (name === 'task.journal') return this.journal(root, id, args.entry || {}, extra);
    throw new Error('Unsupported task operation: ' + name);
  }
}

module.exports = { TaskStore, applyEntry, SCHEMA, STATES };
