'use strict';
/*
 * Scheduled tasks: a prompt the assistant runs on a schedule — "every weekday at 8, list what
 * changed in Research yesterday", "every Friday, draft next week's reading from Sources".
 *
 * A task runs as an ordinary turn in the vault's assistant session, announced in the chat
 * first, so its answer arrives where every answer does and any edit it proposes waits for
 * review like any other. The app's rule that the assistant never changes a note unseen holds
 * for tasks too. Optionally, the answer is also saved as a new note in a folder of your
 * choosing — a note you asked for, written by the app, not an edit by the model.
 *
 * Tasks run while Integra is open. One that came due while it was closed runs once when the
 * vault opens (unless "catch up" is off), and never while another turn is running: it waits
 * for the assistant to be free. Kept per vault in Application Support/Integra/tasks/.
 */
const path = require('node:path');
const crypto = require('node:crypto');
const cron = require('./cron');
const { runScheduled, linked } = require('./scheduledRun');
const policy = require('./scheduledPolicy');
const appFiles = require('./appFiles');
const { capture, assertCurrent } = require('./vaultBoundary');

const TICK_MS = 20000;
const TURN_LIMIT_MS = 15 * 60000;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

class Scheduler {
  constructor({ base, vault, engine, history, notify, ledger = null, turnLimitMs = TURN_LIMIT_MS, identity = null, readNote = null }) {
    Object.assign(this, { base, vault, engine, history, notify, ledger, identity });
    this.readNote = readNote || (async p => ({ ...await vault.read(p), exists: true }));
    this.turnLimitMs = turnLimitMs;
    this.root = null;
    this.loadedGeneration = null;
    this.writes = Promise.resolve();
    this.tasks = [];
    this.running = null;
    this.timer = setInterval(() => this.tick().catch(() => {}), TICK_MS);
  }

  file(root = this.root) {
    const key = this.identity?.keys.get(root);
    return key ? path.join(this.base, 'tasks', 'schedules', `${key}.json`) : this.legacyFile(root);
  }
  legacyFile(root) { return path.join(this.base, 'tasks', `${hash(root)}.json`); }

  async load() {
    if (!this.vault.isOpen) { this.root = null; this.tasks = []; return false; }
    if (this.root === this.vault.root && this.loadedGeneration === this.vault.generation) return true;
    const owner = capture(this.vault);
    let tasks;
    // Unreadable: kept aside (jsonFile.js) rather than saved over with no tasks.
    if (this.identity) { await this.identity.resolve(owner.root); assertCurrent(this.vault, owner); }
    tasks = await appFiles.readJson(this.file(owner.root), () => null, { valid: Array.isArray });
    if (tasks === null) {
      const firstIdentity = crypto.createHash('sha256').update(owner.root).digest('hex');
      const canAdopt = !this.identity || this.identity.keys.get(owner.root) === firstIdentity;
      tasks = canAdopt ? await appFiles.readJson(this.legacyFile(owner.root), () => [], { valid: Array.isArray }) : [];
      assertCurrent(this.vault, owner);
      if (this.identity && tasks.length) await this.persist(owner.root, tasks);
    }
    assertCurrent(this.vault, owner);
    this.root = owner.root; this.loadedGeneration = owner.generation;
    this.tasks = Array.isArray(tasks) ? tasks : [];
    // Coming back to a vault: a task that came due while Integra was closed runs once, now;
    // with catch-up off it simply waits for its next time.
    const now = new Date();
    for (const t of this.tasks) {
      const since = t.lastRun || t.created;
      const missed = t.enabled && cron.previous(t.schedule, now, new Date(since));
      const interrupted = t.pendingRun?.started > (t.lastRun || 0) && t.pendingRun.occurrence?.startsWith('schedule:');
      t.dueAt = interrupted && t.enabled && t.catchUp !== false ? Number(t.pendingRun.occurrence.slice(9))
        : missed && t.catchUp !== false ? missed.getTime() : this.nextAt(t, now);
    }
    return true;
  }

  async persist(root = this.root, tasks = this.tasks) {
    const file = this.file(root), data = JSON.stringify(tasks, null, 2);
    const save = () => appFiles.writeText(file, data);
    this.writes = this.writes.catch(() => {}).then(save);
    await this.writes; this.notify();
  }

  nextAt(task, from = new Date()) {
    try { return cron.next(task.schedule, from)?.getTime() ?? null; } catch { return null; }
  }

  /** The tasks, each with its schedule in words and when it next runs. */
  async list() {
    if (!(await this.load())) return [];
    return this.tasks.map(({ pendingRun, ...t }) => ({ ...t, resumable: !!pendingRun, runStage: pendingRun?.stage, describe: cron.describe(t.schedule), running: this.running === t.id }));
  }

  /** A schedule checked as it is typed: in words and its next three times, or what is wrong. */
  preview(schedule) {
    try {
      const times = [];
      let at = new Date();
      for (let i = 0; i < 3; i += 1) { at = cron.next(schedule, at); if (!at) break; times.push(at.getTime()); }
      return { ok: true, describe: cron.describe(schedule), next: times };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  async save(input) {
    if (!(await this.load())) throw new Error('Open a vault first');
    const name = String(input.name || '').trim();
    const prompt = String(input.prompt || '').trim();
    if (!name) throw new Error('Give the task a name');
    if (prompt.length > 20000) throw new Error('Keep the scheduled prompt under 20,000 characters');
    if (!prompt) throw new Error('Say what the assistant should do');
    cron.parse(input.schedule);
    const saveTo = String(input.saveTo || '').trim().replace(/^\/+|\/+$/g, '');
    if (saveTo) this.vault.resolve(saveTo); // refuses a folder outside the vault
    const existing = this.tasks.find((t) => t.id === input.id);
    if (existing && this.running === existing.id) throw new Error('Wait for the task to finish before editing it');
    const controls = policy.options(input, this.vault);
    const task = {
      ...(existing || { id: crypto.randomUUID(), created: Date.now(), lastRun: null, lastStatus: null }),
      name, prompt, schedule: input.schedule.trim(), enabled: input.enabled !== false,
      catchUp: input.catchUp !== false, saveTo, ...controls,
    };
    task.dueAt = this.nextAt(task);
    if (existing) Object.assign(existing, task); else this.tasks.push(task);
    await this.persist();
    return task;
  }

  async remove(id) {
    if (!(await this.load())) return;
    if (this.running === id) throw new Error('Stop the running task before deleting it');
    this.tasks = this.tasks.filter((t) => t.id !== id);
    await this.persist();
  }

  async setEnabled(id, enabled) {
    if (!(await this.load())) return;
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    t.enabled = enabled;
    t.dueAt = this.nextAt(t);
    await this.persist();
  }

  async tick() {
    if (!(await this.load()) || this.running || this.engine.busy) return;
    const now = Date.now();
    const due = this.tasks.filter(t => t.enabled && t.dueAt && t.dueAt <= now)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.dueAt - b.dueAt)[0];
    if (due) await this.run(due.id, 'schedule');
  }

  run(id, reason = 'manual') { return runScheduled.call(this, id, reason); }

  async vaultKey(root) {
    await this.identity.resolve(root);
    return path.basename(this.identity.file(root), '.json');
  }

  async runs(id) {
    if (!(await this.load())) throw new Error('Open a vault first');
    const owner = capture(this.vault), task = this.tasks.find(t => t.id === id);
    if (!task || !this.ledger) throw new Error('Run history is unavailable');
    task.vaultKey = this.identity ? await this.vaultKey(owner.root) : hash(owner.root);
    assertCurrent(this.vault, owner);
    const result = await this.ledger.inspect(task); assertCurrent(this.vault, owner); return result;
  }

  stop() { clearInterval(this.timer); this.abortRun?.(); }
}

module.exports = { Scheduler, linked };
