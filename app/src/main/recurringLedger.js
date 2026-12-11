'use strict';
/* Scheduled occurrences keep their identity across retries and catch-up. Manual runs use
 * separate identities. Every mutation echoes the admitted attempt to fence out old writers. */
const { randomUUID } = require('node:crypto');

const MINUTE = 60000;

/** Statuses that mean the slot owes nothing this time. `new`/`retry`/`refresh` run. */
const SKIPS = new Set(['unchanged', 'refused', 'deferred']);

class RecurringLedger {
  constructor({ engine, every = 'hour', clock = () => Date.now(),
    heartbeatMs = 30 * 1000, staleMs = 20 * MINUTE }) {
    if (!engine || typeof engine.request !== 'function') throw new Error('A recurring ledger needs the assistant engine');
    Object.assign(this, { engine, every, clock, heartbeatMs, staleMs });
  }

  /** The ledger's key for one of this app's scheduled tasks. */
  definition(task) { return `${task.vaultKey ? `vault:${task.vaultKey}:` : ''}task:${task.id}`; }

  /**
   * What this task's slot owes. Withhold execution if admission could not be established.
   */
  async begin(task, { manual = false, inputs = {}, full = false, occurrence: previous = null } = {}) {
    const definition = this.definition(task), at = Math.floor(this.clock() / 1000);
    try {
      if (!manual && !Number.isFinite(task.dueAt)) throw new Error('Task has no scheduled occurrence');
      const occurrence = previous || (manual ? `manual:${randomUUID()}` : `schedule:${task.dueAt}`);
      const reply = await this.engine.request('recurring.begin', {
        definition, every: this.every, at, inputs, occurrence, full,
        priority: task.priority || 0, caps: { running: 1 }, budget: task.periodBudget || undefined,
      });
      const run = reply?.run;
      if (!run || !['new', 'retry', 'refresh', ...SKIPS].includes(run.status) || !run.run_id && !SKIPS.has(run.status))
        throw new Error('The ledger did not return a valid admission');
      return {
        definition, status: String(run.status || 'unknown'), runId: run.run_id ?? null,
        reason: run.reason || '', resume: run.resume ?? null, attempt: run.attempts ?? 1,
        skip: SKIPS.has(run.status), occurrence, remaining: run.remaining || {}, changed: run.changed || [], scope: run.scope || 'full',
      };
    } catch (error) {
      return { definition, status: 'unavailable', runId: null, reason: error.message, skip: true };
    }
  }

  async inspect(task) {
    return this.engine.request('recurring.inspect', { definition: this.definition(task) });
  }

  async checkpoint(lease, stage, done = []) {
    if (!lease?.runId) return;
    return this.engine.request('recurring.checkpoint', { definition: lease.definition,
      run_id: lease.runId, attempt: lease.attempt, stage, done });
  }

  /** Keep the leased run alive while the turn runs; returns the function that stops doing so. */
  hold(lease) {
    if (!lease || !lease.runId || lease.status === 'unavailable') return () => {};
    const beat = () => {
      this.engine.request('recurring.heartbeat', { definition: lease.definition, run_id: lease.runId, attempt: lease.attempt })
        .catch(() => {});
    };
    const timer = setInterval(beat, this.heartbeatMs);
    if (timer.unref) timer.unref();
    return () => clearInterval(timer);
  }

  /** Record the outcome. A run the host never leased, or the ledger cannot hold, settles nothing. */
  async finish(lease, { status, outputs = [], usage = null, failed = false, reason = '' }) {
    if (!lease || !lease.runId || lease.status === 'unavailable') return null;
    try {
      return await this.engine.request('recurring.finish', {
        definition: lease.definition, run_id: lease.runId, attempt: lease.attempt, outputs, usage,
        failed: failed === true, reason,
      });
    } catch { return null; }
  }

  /** Retire runs a killed app left in flight, so their slots are owed again rather than blocked. */
  async reconcile() {
    try {
      return await this.engine.request('recurring.reconcile', {
        stale_after: Math.floor(this.staleMs / 1000),
      });
    } catch { return null; }
  }
}

/** Normalize the engine's terminal accounting without turning unknown cost into zero. */
function turnUsage(totals) {
  if (!totals || !totals.by_source || typeof totals.by_source !== 'object') return null;
  const sources = Object.values(totals.by_source);
  const figure = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const usage = {};
  if (totals.tokens_complete !== false && !totals.in_flight && sources.every(s => s && figure(s.input_tokens) && figure(s.output_tokens))) {
    usage.tokens = sources.reduce((n, s) => n + s.input_tokens + s.output_tokens, 0);
  }
  if (totals.cost_complete === true && figure(totals.usd_known)) usage.usd = totals.usd_known;
  return Object.keys(usage).length ? usage : null;
}

module.exports = { RecurringLedger, SKIPS, turnUsage };
