'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ReminderStore, ReminderClock, lateness } = require('../src/main/reminders');

const MIN = 60000;
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'integra-reminders-'));

test('reminders are kept app-wide, soonest first, and survive a restart', async () => {
  const base = dir(); let now = 1_000_000;
  const store = new ReminderStore(base, { now: () => now });
  await store.add({ text: '  call   the printer ', at: now + 60 * MIN });
  await store.add({ text: 'post the edition', at: now + 5 * MIN, source: 'assistant' });
  const again = new ReminderStore(base, { now: () => now });
  const list = await again.list();
  assert.deepEqual(list.map((r) => [r.text, r.source, r.fired]), [['post the edition', 'assistant', false], ['call the printer', 'you', false]]);
});

test('a reminder needs text and a time to come', async () => {
  const now = 1_000_000;
  const store = new ReminderStore(dir(), { now: () => now });
  await assert.rejects(store.add({ text: ' ', at: now + MIN }), /Write what/);
  await assert.rejects(store.add({ text: 'x', at: now - 1 }), /passed/);
  await assert.rejects(store.add({ text: 'x', at: NaN }), /date and time/);
});

test('each reminder is notified once at its time, and stays listed as shown', async () => {
  let now = 1_000_000;
  const store = new ReminderStore(dir(), { now: () => now });
  const sent = []; let changed = 0;
  const clock = new ReminderClock({ store, now: () => now, notify: (n) => sent.push(n), changed: () => { changed += 1; } });
  await store.add({ text: 'stand up', at: now + MIN });
  await clock.check();
  assert.equal(sent.length, 0);
  now += MIN;
  await clock.check(); await clock.check();
  clock.stop();
  assert.deepEqual(sent.map((n) => n.body), ['stand up']);
  assert.equal(changed, 1);
  assert.equal((await store.list())[0].fired, true);
  await store.clearShown();
  assert.deepEqual(await store.list(), []);
});

test('one missed while the app was closed says how late it is', async () => {
  let now = 1_000_000;
  const store = new ReminderStore(dir(), { now: () => now });
  await store.add({ text: 'water the plants', at: now + MIN });
  now += 3 * 60 * MIN;
  const sent = [];
  const clock = new ReminderClock({ store, now: () => now, notify: (n) => sent.push(n) });
  await clock.check(); clock.stop();
  assert.equal(sent[0].body, 'water the plants (3 hours late)');
  assert.equal(lateness(now, now + 30 * 1000), '');
});
