'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Scheduler } = require('../src/main/scheduler');
const { Vault } = require('../src/main/vault');

async function fixture(t, action, limit = 1000) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-schedule-'));
  const a = path.join(base, 'A'), b = path.join(base, 'B'); await fs.mkdir(a); await fs.mkdir(b);
  const vault = new Vault(); await vault.open(a);
  const listeners = new Set(), histories = [];
  const emit = e => { for (const fn of [...listeners]) fn(e); };
  const engine = { busy: false, generation: 1, announce: () => {},
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    request: op => op === 'turn' ? action({ emit, vault, engine, a, b }) : Promise.resolve({}),
  };
  const scheduler = new Scheduler({ base, vault, engine, turnLimitMs: limit, notify: () => {},
    history: { noteTask: async (...args) => histories.push(args) } });
  t.after(async () => { scheduler.stop(); await vault.close(); await fs.rm(base, { recursive: true, force: true }); });
  const task = await scheduler.save({ name: 'Audit', prompt: 'Fixture', schedule: '0 8 * * *', saveTo: 'Output' });
  return { scheduler, task, vault, engine, listeners, a, b, histories };
}

test('a successful scheduled turn publishes its answer and task state in its original vault', async t => {
  const h = await fixture(t, async ({ emit }) => { emit({ type: 'answer', text: 'ONLY_A', turn_id: 't' }); emit({ type: 'done', status: 'completed', turn_id: 't' }); return { turn_id: 't' }; });
  const result = await h.scheduler.run(h.task.id);
  assert.match((await h.vault.read(result.lastNote)).content, /ONLY_A/);
  assert.equal(h.histories[0][2].root, h.a); assert.equal(h.listeners.size, 0);
});

for (const kind of ['reset', 'switch back', 'cancelled', 'incomplete', 'missing status', 'unavailable']) {
  test(`${kind} prevents scheduled output publication`, async t => {
    const h = await fixture(t, async ({ emit, vault, engine, a, b }) => {
      emit({ type: 'answer', text: 'ONLY_A' });
      if (kind === 'reset' || kind === 'switch back') {
        await vault.open(b); engine.generation++;
        if (kind === 'switch back') await vault.open(a);
        emit({ type: 'reset' });
      } else emit(kind === 'unavailable' ? { type: kind } : { type: 'done', status: kind === 'missing status' ? undefined : kind });
      return {};
    });
    await h.scheduler.run(h.task.id);
    assert.equal(await fs.access(path.join(h.a, 'Output')).then(() => true, () => false), false);
    assert.deepEqual(await fs.readdir(h.b), []);
    assert.equal(await fs.access(h.scheduler.file(h.b)).then(() => true, () => false), false);
    assert.equal(h.histories.length, 0); assert.equal(h.listeners.size, 0);
  });
}

test('timeout and turn request failures remove listeners and do not publish partial answers', async t => {
  for (const fail of [false, true]) {
    const h = await fixture(t, async ({ emit }) => { emit({ type: 'answer', text: 'ONLY_A' }); if (fail) throw new Error('fixture failed'); return new Promise(() => {}); }, 15);
    const result = await h.scheduler.run(h.task.id);
    assert.match(result.lastStatus, fail ? /error/ : /timed out/);
    assert.equal(h.listeners.size, 0); assert.equal(h.scheduler.running, null);
    assert.equal(await fs.access(path.join(h.a, 'Output')).then(() => true, () => false), false);
  }
});

test('a switch during delayed note creation rechecks the original session before writing', async t => {
  const h = await fixture(t, async ({ emit }) => { emit({ type: 'answer', text: 'ONLY_A' }); emit({ type: 'done', status: 'completed' }); return {}; });
  const create = h.vault.create.bind(h.vault);
  h.vault.create = async (...args) => { await h.vault.open(h.b); return create(...args); };
  const result = await h.scheduler.run(h.task.id);
  assert.match(result.lastStatus, /Vault changed/); assert.deepEqual(await fs.readdir(h.b), []);
});
