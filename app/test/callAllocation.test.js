'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Allocator, Budget, Capacity } = require('../src/main/calls/allocation');

test('all 64 participants contribute proportionally to capacity; there is no relay shortlist', () => {
  const allocator = new Allocator(), peers = Array.from({ length: 64 }, (_, i) => ({ id: `${i}`.padStart(2, '0'), capacity: (i % 4 + 1) * 125000 }));
  const counts = new Map(peers.map(p => [p.id, 0]));
  for (let i = 0; i < 64000; i++) {
    const id = allocator.choose(peers, 1200, () => 63); counts.set(id, counts.get(id) + 1);
  }
  const total = peers.reduce((sum, p) => sum + p.capacity, 0);
  for (const p of peers) assert.ok(Math.abs(counts.get(p.id) / 64000 - p.capacity / total) < 0.001, p.id);
});
test('removed and zero-capacity participants stop receiving assignments; newcomers participate', () => {
  const allocator = new Allocator();
  for (let i = 0; i < 50; i++) allocator.choose([{ id: 'a', capacity: 1 }, { id: 'b', capacity: 2 }], 100, () => 3);
  const selected = new Set();
  for (let i = 0; i < 50; i++) selected.add(allocator.choose([{ id: 'b', capacity: 0 }, { id: 'c', capacity: 1 }, { id: 'd', capacity: 2 }], 100, () => 3));
  assert.deepEqual([...selected].sort(), ['c', 'd']); assert.equal(allocator.finish.has('a'), false);
  assert.equal(allocator.choose([{ id: 'b', capacity: NaN }], 100, () => 3), null);
});
test('upload budgets bound bursts and total bytes; congestion reduces observed capacity', () => {
  const budget = new Budget(1000, 0);
  assert.equal(budget.take(500, 0), true); assert.equal(budget.take(1, 0), false);
  assert.equal(budget.take(500, 500), true); assert.equal(budget.take(501, 1000), false);
  budget.set(0); assert.equal(budget.take(1, 10000), false);
  const capacity = new Capacity(125000); capacity.sample(32768, 10);
  assert.ok(capacity.estimate <= 125000); const old = capacity.estimate; capacity.congested(); assert.ok(capacity.estimate < old);
});
