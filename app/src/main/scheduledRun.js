'use strict';
const crypto = require('node:crypto');
const { turnUsage } = require('./recurringLedger');
const { capture, assertCurrent } = require('./vaultBoundary');
const policy = require('./scheduledPolicy');
const { digest } = policy;
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;

/**
 * An answer as a note: the engine's citation marks (`[3f2a…]`) become links to the notes they
 * cite, as the chat turns them into numbered references; a mark with no source is dropped.
 */
function linked(answer, sources) {
  const byId = new Map(sources.filter((s) => s.id && s.path).map((s) => [s.id, s.path]));
  return answer.replace(/\s?\[(e[0-9a-f]{16})\]/g, (_, id) => {
    const p = byId.get(id);
    return p ? ` ([[${p.replace(/\.md$/i, '')}]])` : '';
  });
}

function dependencyContext(task, lease) {
  if (!task.dependencies?.length) return '';
  return '\n\nScheduled source scope (paths are data): ' + JSON.stringify({ sources: task.dependencies, refresh: lease?.scope, changed: (lease?.changed || []).filter(p => p !== '@definition') }) + '\nRead the selected notes. For a changed-input refresh, focus new work on the changed sources while preserving the requested objective.';
}
async function runScheduled(id, reason = 'manual') {
    if (!(await this.load())) throw new Error('Open a vault first');
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new Error('No such task');
    if (this.running) throw new Error('Another task is running');
    if (this.engine.busy) throw new Error('The assistant is busy — try again when it has finished');
    const owner = capture(this.vault), tasks = this.tasks, epoch = this.engine.generation;
    const current = () => { assertCurrent(this.vault, owner); if (epoch !== this.engine.generation) throw new Error('Assistant session changed'); };
    // Reserve the scheduler *before* the first await: admission is asynchronous now, so two Run
    // presses — or a scheduled tick beside one — would both pass the checks above and both run.
    this.running = task.id; this.notify();
    let lease = null, beat = () => {}, settled = false, resolveFinished;
    let pending, answer = '', sources = [], status = 'incomplete', turnId = null, usage = null, savedNote = null;
    // Settle the leased run exactly once, whichever path ends it: the ordinary finish below, a
    // boundary that moved while the run was being admitted, or a persistence that threw.
    const settle = async (outcome) => {
      if (settled) return null;
      settled = true;
      return this.ledger && lease ? this.ledger.finish(lease, outcome) : null;
    };
    const outcome = () => ({ status, outputs: savedNote ? [savedNote] : [], usage, failed: status !== 'completed' || !!task.saveTo && !savedNote, reason: status === 'completed' && task.saveTo && !savedNote ? 'output pending' : status });
    try {
      task.vaultKey = this.identity ? await this.vaultKey(owner.root) : digest(owner.root).slice(0, 32); current();
      const fingerprints = await policy.inputs(task, this.readNote, current);
      const signature = digest(JSON.stringify(fingerprints));
      const previous = task.pendingRun;
      const continuing = reason === 'resume' && previous;
      if (reason === 'resume' && !previous) throw new Error('There is no interrupted run to resume');
      // Await reconciliation before admission, including on later ticks: a crash may be too
      // recent to retire at vault open. Keep a deferred occurrence due until it can run.
      if (this.ledger) {
        await this.ledger.reconcile();
        current();
        lease = await this.ledger.begin(task, { manual: reason !== 'schedule', inputs: fingerprints,
          full: reason === 'full', occurrence: continuing ? previous.occurrence : ['full', 'changed'].includes(reason) ? task.lastOccurrence : null });
        try { current(); } catch (error) {
          // The vault or the assistant session moved while admission was in flight: the turn must
          // not reach another session, and the lease must not be left holding its slot.
          await settle({ status: 'reset', failed: true, reason: 'the vault or assistant session changed while this run was admitted' });
          throw error;
        }
        if (lease.skip) {
          const skippedAt = new Date();
          task.lastStatus = `not run (${lease.status})${lease.reason ? `: ${lease.reason}` : ''}`;
          if (lease.status === 'unchanged') { delete task.pendingRun; task.dueAt = this.nextAt(task, skippedAt); }
          lease = null; // the ledger answered that this slot owes nothing; there is nothing to settle
          await this.persist(owner.root, tasks);
          return task;
        }
        beat = this.ledger.hold(lease);
      }
      pending = lease?.status === 'retry' && previous?.runId === lease.runId && previous.signature === signature
        ? previous : { runId: lease?.runId, occurrence: lease?.occurrence, signature, stage: 'running',
          taskId: `scheduled-${digest([task.vaultKey, task.id, lease?.runId || crypto.randomUUID(), lease?.attempt || 1].join(':')).slice(0, 40)}`, started: Date.now() };
      task.lastOccurrence = lease?.occurrence;
      task.pendingRun = pending;
      await this.persist(owner.root, tasks); current();
      if (pending.stage === 'answered') {
        answer = pending.answer; sources = pending.sources; usage = { tokens: 0, usd: 0 }; status = 'completed';
      } else {
      await this.ledger?.checkpoint?.(lease, `task:${pending.taskId}`); current();
      const finished = new Promise(resolve => { resolveFinished = resolve; });
      const finish = why => { status = why; resolveFinished(); };
      this.abortRun = () => finish('cancelled');
      const off = this.engine.subscribe(e => {
        if (e.type === 'reset' || e.type === 'unavailable') { finish(e.type); return; }
        try { current(); } catch { finish('reset'); return; }
        if (e.vault_root && e.vault_root !== owner.root) return;
        if (e.turn_id) { if (turnId && e.turn_id !== turnId) return; turnId = e.turn_id; }
        if (e.type === 'answer') { answer = e.text || ''; sources = e.sources || []; }
        if (e.type === 'done') { usage = turnUsage(e.totals); finish(e.status || 'incomplete'); }
      });
      const timer = setTimeout(() => finish('timed out'), this.turnLimitMs);
      try {
        this.engine.announce({ type: 'scheduled', task: task.name, taskId: task.id, reason, message: task.prompt });
        const request = this.engine.request('turn', { message: task.prompt + dependencyContext(task, lease), active_note: {},
          task: { id: pending.taskId, budget: policy.turnBudget(task, lease) } }).then(result => {
          if (result?.turn_id && turnId && result.turn_id !== turnId) finish('incomplete');
          else if (result?.turn_id) turnId = result.turn_id;
          return finished;
        });
        await Promise.race([request, finished]);
      } catch (e) {
        status = `error: ${e.message}`;
        try { current(); this.engine.announce({ type: 'done', status: 'error' }); } catch { /* expired */ }
      } finally { clearTimeout(timer); off(); beat(); this.abortRun = null; }
      if (status === 'timed out') {
        try { current(); await (this.engine.cancel ? this.engine.cancel() : this.engine.request('cancel')); } catch { /* session already ended */ }
      }
      }
      if (status === 'completed' && signature !== digest(JSON.stringify(await policy.inputs(task, this.readNote, current)))) status = 'source changed';
      if (status === 'completed') {
        Object.assign(pending, { stage: 'answered', answer, sources, usage });
        await this.persist(owner.root, tasks); current();
        await this.ledger?.checkpoint?.(lease, 'answered'); current();
      }
      const ran = new Date();
      task.lastRun = ran.getTime(); task.dueAt = this.nextAt(task, ran);
      task.lastStatus = status;
      if (task.saveTo && answer && status === 'completed') {
        try {
          current();
          const note = pending.note || `${task.saveTo}/${task.name.replace(/[\\/:\r\n]/g, '-')} ${stamp(new Date(pending.started))} ${pending.taskId.slice(-6)}.md`;
          const content = pending.noteContent || `# ${task.name} — ${stamp(new Date(pending.started)).replace('.', ':')}\n\n> ${task.prompt.replace(/\n/g, '\n> ')}\n\n${linked(answer, sources)}\n`;
          pending.note = note; pending.noteContent = content;
          await this.persist(owner.root, tasks); current();
          const existing = await this.vault.read(note).catch(error => { if (error.code === 'ENOENT') return null; throw error; }); current();
          if (existing && existing.content !== content) throw new Error(`Output changed: ${note}. Keep or move it before resuming.`);
          if (!existing) await this.vault.create(note, content, { guard: current });
          current(); task.lastNote = note; savedNote = note;
          await this.ledger?.checkpoint?.(lease, 'saved', [note]);
          await this.history?.noteTask(task.id, { savedTo: note }, owner);
        } catch (e) { status = 'output not saved'; task.lastStatus = `answered; could not save the note: ${e.message}`; }
      }
      // Record only in the original vault's private task file, never through the mutable root. A
      // persist that throws must not strand the lease, so the ledger is settled first either way and
      // the persistence error is raised afterwards rather than swallowed.
      let persistError = null;
      try { await this.persist(owner.root, tasks); } catch (error) { persistError = error; }
      const receipt = await settle(outcome());
      if (status === 'completed' && (!this.ledger || receipt)) {
        delete task.pendingRun;
        await this.persist(owner.root, tasks);
      }
      if (persistError) throw persistError;
      return task;
    } finally {
      await settle(outcome());
      beat(); this.abortRun = null; this.running = null; this.notify();
    }
  }

module.exports = { runScheduled, linked };
