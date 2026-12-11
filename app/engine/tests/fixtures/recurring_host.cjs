'use strict';
// Exercise the real GUI scheduler against the Python wire contract and disk ledger.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Scheduler } = require(path.join(process.env.INTEGRA_GUI_ROOT, 'src/main/scheduler'));
const { RecurringLedger } = require(path.join(process.env.INTEGRA_GUI_ROOT, 'src/main/recurringLedger'));
const python = process.env.INTEGRA_TEST_PYTHON;

(async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-recurring-integration-'));
  const listeners = new Set();
  const calls = [];
  let now = Date.UTC(2026, 9, 21, 8), turns = 0;
  function wire(op, args) {
    const result = spawnSync(python, ['-c',
      'import json,sys;from integra_runtime.recurring_protocol import run;print(json.dumps(run(sys.argv[1],json.loads(sys.argv[2]))))',
      op, JSON.stringify(args)], { env: { ...process.env, INTEGRA_RECURRING_DIR: path.join(base, 'ledger') }, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout);
  }
  // This shape comes from the engine's actual accounting serializer, not a fabricated turn reply.
  const metered = spawnSync(python, ['-c', 'import json;from integra_runtime.metering import Totals;t=Totals();t.add(dict(source="model",input_tokens=100,output_tokens=23,usd=0.002));print(json.dumps(t.summary()))'],
    { env: process.env, encoding: 'utf8' });
  assert.equal(metered.status, 0, metered.stderr);
  const totals = JSON.parse(metered.stdout);
  const engine = {
    busy: false, generation: 1, announce() {},
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async request(op, args) {
      calls.push({ op, args });
      if (op !== 'turn') return wire(op, args);
      const turn_id = `turn-${++turns}`;
      setImmediate(() => { for (const fn of listeners) fn({ type: 'done', status: 'completed', turn_id, totals }); });
      return { turn_id }; // Server's acknowledgement contains no accounting.
    },
  };
  const vault = { isOpen: true, root: path.join(base, 'vault'), generation: 1, resolve: p => p };
  const ledger = new RecurringLedger({ engine, clock: () => now });
  const scheduler = new Scheduler({ base, vault, engine, ledger, notify() {} });
  try {
    const task = await scheduler.save({ name: 'quarter-hour', prompt: 'test', schedule: '*/15 * * * *' });
    const first = now;
    task.dueAt = first;
    await scheduler.run(task.id, 'schedule');
    now += 15 * 60000;
    task.dueAt = now;
    await scheduler.run(task.id, 'schedule');
    assert.equal(turns, 2, 'both quarter-hour occurrences must run');
    now += 3600000;
    task.dueAt = first;
    await scheduler.run(task.id, 'schedule');
    assert.equal(turns, 2, 'a catch-up of the same occurrence cannot run again in another hour');
    await scheduler.run(task.id, 'manual');
    task.dueAt = now;
    await scheduler.run(task.id, 'schedule');
    assert.equal(turns, 4, 'manual and scheduled work must have separate identities');
    const state = wire('recurring.inspect', { definition: ledger.definition(task) });
    assert.equal(state.runs.length, 4);
    assert.ok(state.runs.every(run => run.state === 'completed'));
    assert.ok(state.runs.every(run => run.usage.tokens === 123 && run.usage.usd === 0.002));
    console.log('Four occurrences completed; repeat deduplicated across clock windows; real terminal totals recorded.');
  } finally {
    scheduler.stop();
    await fs.rm(base, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
