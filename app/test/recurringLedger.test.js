'use strict';
/*
 * Increment 7's host wiring: a scheduled task asks the engine's recurring ledger what its slot
 * owes before it runs, keeps the run alive while it runs, and settles it afterwards.
 *
 * The claim that matters is the one an assertion can see: when the ledger says the slot owes
 * nothing, **no turn is requested** — the schedule does not run a second time for the same slot.
 * The falsification is to delete the skip branch in `Scheduler.run` and watch these go red.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Scheduler } = require('../src/main/scheduler');
const { RecurringLedger } = require('../src/main/recurringLedger');
const { Vault } = require('../src/main/vault');

/** A recording engine: `answer(op)` says what each ledger op replies, `turn` runs `action`. */
function fakeEngine({ answer = (op) => (op === 'recurring.begin'
  ? { run: { run_id: 's1', slot: 1, status: 'new', reason: '' } } : {}), action = null } = {}) {
  const listeners = new Set(), calls = [];
  const engine = {
    busy: false, generation: 1, calls,
    announce: () => {},
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    emit: (e) => { for (const fn of [...listeners]) fn(e); },
    request: async (op, args) => {
      calls.push({ op, args });
      if (op === 'turn') return action ? action({ engine, emit: engine.emit }) : {};
      return answer(op, args);
    },
  };
  return engine;
}

async function fixture(t, { answer, action, clock = () => Date.UTC(2026, 9, 21, 8, 30, 0), engine: given } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-ledger-'));
  const vaultRoot = path.join(base, 'Vault'); await fs.mkdir(vaultRoot);
  const vault = new Vault(); await vault.open(vaultRoot);
  const engine = given || fakeEngine({ answer, action });
  const ledger = new RecurringLedger({ engine, clock, heartbeatMs: 20 });
  const scheduler = new Scheduler({ base, vault, engine, ledger, notify: () => {},
    history: { noteTask: async () => {} } });
  t.after(async () => {
    scheduler.stop(); await vault.close(); await fs.rm(base, { recursive: true, force: true });
  });
  const task = await scheduler.save({ name: 'Audit', prompt: 'Fixture', schedule: '0 8 * * *', saveTo: 'Output' });
  return { scheduler, task, vault, engine, ledger, base };
}

const completed = async ({ emit }) => {
  emit({ type: 'answer', text: 'ANSWER', turn_id: 't1' });
  emit({ type: 'done', status: 'completed', turn_id: 't1', totals: {
    by_source: { model: { input_tokens: 100, output_tokens: 20 } }, usd_known: 0.002, cost_complete: true,
  } });
  return { turn_id: 't1' };
};

test('a scheduled slot asks the ledger for the task\'s own definition on an hour grid', async (t) => {
  const h = await fixture(t, { action: completed });
  const dueAt = h.task.dueAt;
  await h.scheduler.run(h.task.id, 'schedule');
  const begin = h.engine.calls.find((c) => c.op === 'recurring.begin');
  assert.ok(begin, 'recurring.begin was asked');
  assert.equal(begin.args.definition, h.ledger.definition(h.task));
  assert.equal(begin.args.every, 'hour');
  assert.equal(begin.args.at, Math.floor(Date.UTC(2026, 9, 21, 8, 30, 0) / 1000));
  assert.equal(begin.args.occurrence, `schedule:${dueAt}`, 'identity is the due occurrence, even on catch-up');
});

for (const status of ['unchanged', 'refused', 'deferred']) {
  test(`the ledger answering ${status} runs no turn, and says which answer withheld it`, async (t) => {
    const h = await fixture(t, {
      answer: (op) => (op === 'recurring.begin'
        ? { run: { run_id: 's1', slot: 1, status, reason: `${status} because` } } : {}),
      action: completed,
    });
    const before = h.engine.calls.filter((c) => c.op === 'turn').length;
    const task = await h.scheduler.run(h.task.id, 'schedule');
    assert.equal(h.engine.calls.filter((c) => c.op === 'turn').length, before, 'no turn was requested');
    assert.match(task.lastStatus, new RegExp(`^not run \\(${status}\\): ${status} because`));
    assert.equal(h.engine.calls.some((c) => c.op === 'recurring.finish'), false, 'nothing to settle');
  });
}

test('a completed run is settled with its own usage and the note it wrote', async (t) => {
  const h = await fixture(t, { action: completed });
  const task = await h.scheduler.run(h.task.id, 'schedule');
  const finish = h.engine.calls.find((c) => c.op === 'recurring.finish');
  assert.ok(finish, 'the run was settled');
  assert.equal(finish.args.definition, h.ledger.definition(h.task));
  assert.equal(finish.args.run_id, 's1');
  assert.equal(finish.args.failed, false);
  assert.deepEqual(finish.args.outputs, [task.lastNote]);
  assert.deepEqual(finish.args.usage, { tokens: 120, usd: 0.002 });
});

test('a run the turn did not complete is settled failed, so it is retried rather than read as new', async (t) => {
  const h = await fixture(t, {
    action: async ({ emit }) => { emit({ type: 'done', status: 'timed out', turn_id: 't1' }); return { turn_id: 't1' }; },
  });
  await h.scheduler.run(h.task.id, 'schedule');
  const finish = h.engine.calls.find((c) => c.op === 'recurring.finish');
  assert.equal(finish.args.failed, true);
  assert.equal(finish.args.reason, 'timed out');
  assert.deepEqual(finish.args.outputs, []);
});

test('a manual run has its own occurrence and cannot consume a scheduled one', async (t) => {
  const h = await fixture(t, {
    answer: (op) => (op === 'recurring.begin' ? { run: { run_id: 's1', slot: 1, status: 'refresh' } } : {}),
    action: completed,
  });
  await h.scheduler.run(h.task.id, 'manual');
  const begin = h.engine.calls.find((c) => c.op === 'recurring.begin');
  assert.match(begin.args.occurrence, /^manual:/);
  assert.equal(h.engine.calls.filter((c) => c.op === 'turn').length, 1, 'the manual run ran');
});

test('an unreachable ledger withholds execution instead of bypassing admission', async (t) => {
  const engine = fakeEngine({ action: completed });
  const ask = engine.request;
  engine.request = async (op, args) => {
    if (op === 'recurring.begin') throw new Error('Unknown operation: recurring.begin');
    return ask(op, args);
  };
  const h = await fixture(t, { engine });
  const task = await h.scheduler.run(h.task.id, 'schedule');
  assert.equal(h.engine.calls.filter((c) => c.op === 'turn').length, 0, 'no unadmitted turn ran');
  assert.match(task.lastStatus, /^not run \(unavailable\): Unknown operation: recurring\.begin$/,
    'the task says in its own words that this run was not deduplicated');
  assert.equal(h.engine.calls.some((c) => c.op === 'recurring.finish'), false, 'no run to settle');
});

test('each admission awaits reconciliation with the host\'s own window', async (t) => {
  const h = await fixture(t, { action: completed });
  await h.scheduler.run(h.task.id, 'schedule'); await h.scheduler.run(h.task.id, 'schedule');
  const sweeps = h.engine.calls.filter((c) => c.op === 'recurring.reconcile');
  assert.equal(sweeps.length, 2, 'retry reconciliation after a recently killed run becomes stale');
  assert.equal(sweeps[0].args.stale_after, 20 * 60, 'the window is the host\'s, in seconds');
});

test('a run in flight is kept alive by a heartbeat', async (t) => {
  let release;
  const running = new Promise((resolve) => { release = resolve; });
  const h = await fixture(t, {
    action: async ({ emit }) => {
      emit({ type: 'answer', text: 'A', turn_id: 't1' });
      await running;
      emit({ type: 'done', status: 'completed', turn_id: 't1' });
      return { turn_id: 't1' };
    },
  });
  const done = h.scheduler.run(h.task.id, 'schedule');
  await new Promise((r) => setTimeout(r, 120));
  const beats = h.engine.calls.filter((c) => c.op === 'recurring.heartbeat');
  assert.ok(beats.length >= 1, `a heartbeat was sent while the turn ran (${beats.length})`);
  assert.equal(beats[0].args.run_id, 's1');
  release();
  await done;
  const after = h.engine.calls.filter((c) => c.op === 'recurring.heartbeat').length;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(h.engine.calls.filter((c) => c.op === 'recurring.heartbeat').length, after,
    'beating stops when the run settles');
});

test('a session that moves while the run is admitted sends no turn and settles the lease', async (t) => {
  const h = await fixture(t, { action: completed });
  const settled = [];
  h.scheduler.ledger = {
    begin: async () => {
      h.engine.generation += 1; // the assistant session was replaced mid-admission
      return { definition: h.ledger.definition(h.task), status: 'new', runId: 's9', reason: '', skip: false };
    },
    hold: () => () => {},
    finish: async (lease, outcome) => { settled.push([lease.runId, outcome.status, outcome.failed]); return null; },
    reconcile: async () => null,
  };
  await assert.rejects(h.scheduler.run(h.task.id, 'schedule'), /session changed/i);
  assert.equal(h.engine.calls.filter((c) => c.op === 'turn').length, 0, 'nothing reached another session');
  assert.deepEqual(settled, [['s9', 'reset', true]], 'the lease was settled as failed, not left holding its slot');
  assert.equal(h.scheduler.running, null, 'the scheduler is free again');
});

test('a run waiting on the ledger reserves the scheduler, so a second one is refused', async (t) => {
  const h = await fixture(t, { action: completed });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  h.scheduler.ledger = {
    begin: async () => { await gate; return { definition: h.ledger.definition(h.task), status: 'new', runId: 's1', reason: '', skip: false }; },
    hold: () => () => {}, finish: async () => null, reconcile: async () => null,
  };
  const first = h.scheduler.run(h.task.id, 'schedule');
  await new Promise((r) => setImmediate(r));
  assert.equal(h.scheduler.running, h.task.id, 'the scheduler was reserved before admission was awaited');
  await assert.rejects(h.scheduler.run(h.task.id, 'schedule'), /Another task is running/);
  release();
  await first;
  assert.equal(h.engine.calls.filter((c) => c.op === 'turn').length, 1, 'exactly one turn was sent');
});

test('a persistence failure settles the leased run and keeps its own error', async (t) => {
  const h = await fixture(t, { action: completed });
  let settledWith = null;
  const settle = h.ledger.finish.bind(h.ledger);
  h.ledger.finish = async (lease, outcome) => { settledWith = outcome.status; return settle(lease, outcome); };
  h.scheduler.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(h.scheduler.run(h.task.id, 'schedule'), /disk full/);
  assert.equal(settledWith, 'incomplete', 'the ledger was settled before the persistence error surfaced');
});

for (const status of ['refused', 'deferred']) {
  test(`${status} keeps the scheduled occurrence due for a later tick`, async t => {
    const h = await fixture(t, { answer: op => op === 'recurring.begin'
      ? { run: { status, reason: 'temporarily busy' } } : {} });
    const due = h.task.dueAt;
    await h.scheduler.run(h.task.id, 'schedule');
    assert.equal(h.task.dueAt, due);
  });
}

test('an admitted retry echoes its attempt on heartbeat and finish', async t => {
  const h = await fixture(t, { answer: op => op === 'recurring.begin'
    ? { run: { status: 'retry', run_id: 's1', attempts: 2 } } : {},
  action: async ({ emit }) => {
    await new Promise(r => setTimeout(r, 60));
    return completed({ emit });
  } });
  await h.scheduler.run(h.task.id, 'schedule');
  for (const op of ['recurring.heartbeat', 'recurring.finish']) {
    assert.equal(h.engine.calls.find(c => c.op === op).args.attempt, 2);
  }
});

test('unknown terminal cost stays unmeasured and unrelated turns cannot replace accounting', async t => {
  const h = await fixture(t, { action: async ({ emit }) => {
    emit({ type: 'answer', turn_id: 't1', text: 'answer' });
    emit({ type: 'done', turn_id: 'other-turn', status: 'completed', totals: {
      by_source: { model: { input_tokens: 999, output_tokens: 999 } }, usd_known: 9, cost_complete: true,
    } });
    emit({ type: 'done', turn_id: 't1', status: 'completed', totals: {
      by_source: { model: { input_tokens: 8, output_tokens: 2 } }, usd_known: 0.01, cost_complete: false,
    } });
    return { turn_id: 't1' };
  } });
  await h.scheduler.run(h.task.id, 'schedule');
  assert.deepEqual(h.engine.calls.find(c => c.op === 'recurring.finish').args.usage, { tokens: 10 });
});

test('selected revisions and policy reach admission and the actual bounded task', async t => {
  const h = await fixture(t, { action: completed });
  await fs.writeFile(path.join(h.vault.root, 'Source.md'), 'Original source');
  await h.scheduler.save({ ...h.task, dependencies: ['Source.md'], priority: 7, budget: { max_requests: 3, max_tokens: 900 }, periodBudget: { tokens: 1000, window: 'day' } });
  await h.scheduler.run(h.task.id);
  const begin = h.engine.calls.find(c => c.op === 'recurring.begin').args;
  assert.equal(begin.inputs['Source.md'], require('node:crypto').createHash('sha256').update('Original source').digest('hex'));
  assert.deepEqual(begin.budget, { tokens: 1000, window: 'day' }); assert.equal(begin.priority, 7); assert.equal(begin.caps.running, 1);
  const turn = h.engine.calls.find(c => c.op === 'turn').args;
  assert.deepEqual(turn.task.budget, { max_requests: 3, max_tokens: 900 }); assert.match(turn.task.id, /^scheduled-/);
  assert.match(turn.message, /Source.md/);
});

test('a saved answer retries publication after restart without another inference or overwriting a changed output', async t => {
  let attempts = 0;
  const h = await fixture(t, { answer: op => op === 'recurring.begin'
    ? { run: { status: ++attempts === 1 ? 'new' : 'retry', run_id: 'same', attempts } } : {}, action: completed });
  const create = h.vault.create.bind(h.vault); let written;
  h.vault.create = async (p, content, opts) => { written = p; await create(p, content, opts); throw Error('lost write receipt'); };
  await h.scheduler.run(h.task.id);
  assert.equal(h.task.pendingRun.stage, 'answered'); assert.match(h.task.lastStatus, /lost write receipt/);
  h.scheduler.root = null; await h.scheduler.load(); // private disk snapshot, as after restart
  h.vault.create = create;
  await h.scheduler.run(h.task.id, 'resume');
  assert.equal(h.engine.calls.filter(c => c.op === 'turn').length, 1);
  assert.deepEqual(await fs.readdir(path.dirname(h.vault.resolve(written))), [path.basename(written)]);
  assert.equal(h.engine.calls.filter(c => c.op === 'recurring.begin')[1].args.occurrence, h.engine.calls.find(c => c.op === 'recurring.begin').args.occurrence);
  assert.deepEqual(h.engine.calls.filter(c => c.op === 'recurring.finish').at(-1).args.usage, { tokens: 0, usd: 0 });
  assert.equal(h.scheduler.tasks[0].pendingRun, undefined);
});

test('a changed source discards a saved answer and starts a fresh durable task', async t => {
  let attempts = 0;
  const h = await fixture(t, { answer: op => op === 'recurring.begin'
    ? { run: { status: ++attempts === 1 ? 'new' : 'retry', run_id: 'same', attempts } } : {}, action: completed });
  await fs.writeFile(path.join(h.vault.root, 'Source.md'), 'Original');
  await h.scheduler.save({ ...h.task, dependencies: ['Source.md'] });
  const create = h.vault.create.bind(h.vault);
  h.vault.create = async () => { throw Error('save denied'); };
  await h.scheduler.run(h.task.id);
  await fs.writeFile(path.join(h.vault.root, 'Source.md'), 'Revised'); h.vault.create = create;
  await h.scheduler.run(h.task.id, 'resume');
  const turns = h.engine.calls.filter(c => c.op === 'turn'); assert.equal(turns.length, 2);
  assert.notEqual(turns[0].args.task.id, turns[1].args.task.id);
});

test('a source changed while the turn runs publishes no stale answer', async t => {
  const h = await fixture(t, { action: async ({ emit }) => {
    await fs.writeFile(path.join(h.vault.root, 'Source.md'), 'Changed during inference'); return completed({ emit });
  } });
  await fs.writeFile(path.join(h.vault.root, 'Source.md'), 'Original'); await h.scheduler.save({ ...h.task, dependencies: ['Source.md'] });
  await h.scheduler.run(h.task.id);
  assert.equal(h.task.lastStatus, 'source changed'); assert.equal(h.task.lastNote, undefined);
  assert.equal(h.engine.calls.find(c => c.op === 'recurring.finish').args.failed, true);
});

test('priority orders due tasks, and malformed or unknown usage cannot escape the limits', async t => {
  const h = await fixture(t, { action: completed });
  const high = await h.scheduler.save({ name: 'High', prompt: 'Test', schedule: '0 8 * * *', priority: 9 });
  for (const task of h.scheduler.tasks) task.dueAt = Date.now() - 1000;
  const ran = []; h.scheduler.run = async id => ran.push(id);
  await h.scheduler.tick(); assert.deepEqual(ran, [high.id]);
  await assert.rejects(h.scheduler.save({ ...high, budget: { max_requests: -1 } }), /positive/);
  assert.equal(require('../src/main/recurringLedger').turnUsage({ tokens_complete: false, by_source: { p: { input_tokens: 0, output_tokens: 0 } }, cost_complete: false }), null);
});

test('schedules adopt legacy data once, follow vault identity on rename, and never cross a replaced folder', async t => {
  const h = await fixture(t, { action: completed });
  h.scheduler.identity = new (require('../src/main/taskIdentity').TaskIdentity)(path.join(h.base, 'tasks'));
  h.scheduler.root = null; await h.scheduler.load();
  assert.equal(h.scheduler.tasks.length, 1);
  const original = h.vault.root, moved = path.join(h.base, 'Moved');
  await h.vault.close(); await fs.rename(original, moved); await h.vault.open(moved);
  assert.equal((await h.scheduler.list()).length, 1);
  await h.vault.close(); await fs.mkdir(original); await h.vault.open(original);
  assert.deepEqual(await h.scheduler.list(), []);
});
