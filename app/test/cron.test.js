'use strict';
/* Cron schedules: parsing, stepping to the next run, missed runs, and words. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const cron = require('../src/main/cron.js');

const at = (s) => new Date(s);
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('next run: daily, hourly, stepped, weekdays, monthly', () => {
  assert.equal(iso(cron.next('0 8 * * *', at('2026-09-25T07:59'))), '2026-09-25 08:00');
  assert.equal(iso(cron.next('0 8 * * *', at('2026-09-25T08:00'))), '2026-09-26 08:00');
  assert.equal(iso(cron.next('30 * * * *', at('2026-09-25T10:31'))), '2026-09-25 11:30');
  assert.equal(iso(cron.next('*/15 * * * *', at('2026-09-25T10:01'))), '2026-09-25 10:15');
  assert.equal(iso(cron.next('0 9 * * 1-5', at('2026-09-26T10:00'))), '2026-09-28 09:00'); // Sat -> Mon
  assert.equal(iso(cron.next('0 9 1 * *', at('2026-09-25T10:00'))), '2026-10-01 09:00');
  assert.equal(iso(cron.next('0 9 * * mon', at('2026-09-25T10:00'))), '2026-09-28 09:00');
});

test('bad schedules say what is wrong', () => {
  assert.throws(() => cron.parse('0 8 * *'), /five parts/);
  assert.throws(() => cron.parse('61 8 * * *'), /out of range/);
  assert.throws(() => cron.parse('0 x * * *'), /not a hour/);
});

test('the last run at or before a moment, for catching up after the app was closed', () => {
  assert.equal(iso(cron.previous('0 8 * * *', at('2026-09-25T09:30'))), '2026-09-25 08:00');
  assert.equal(iso(cron.previous('0 8 * * *', at('2026-09-25T07:30'))), '2026-09-24 08:00');
});

test('common schedules read as words', () => {
  assert.equal(cron.describe('0 8 * * *'), 'Every day at 08:00');
  assert.equal(cron.describe('30 17 * * 1-5'), 'Weekdays at 17:30');
  assert.equal(cron.describe('0 9 * * 1'), 'Every Monday at 09:00');
  assert.equal(cron.describe('0 * * * *'), 'Every hour');
  assert.equal(cron.describe('*/20 * * * *'), 'Every 20 minutes');
  assert.equal(cron.describe('5 4 * 2 *'), 'Cron: 5 4 * 2 *');
});

test('a saved answer links its citations to the notes they cite', () => {
  const { linked } = require('../src/main/scheduler.js');
  const text = 'The party form follows the programme [e0123456789abcdef]. Unknown [eaaaaaaaaaaaaaaaa].';
  assert.equal(linked(text, [{ id: 'e0123456789abcdef', path: 'Articles/On the party form.md' }]),
    'The party form follows the programme ([[Articles/On the party form]]). Unknown.');
});
