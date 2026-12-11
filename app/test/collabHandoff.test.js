'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { handoff } = require('../src/main/collab/handoff');
function fixture() {
  const peer = { authed: true, policy: { ready: true, digest() {} }, syncServing: true };
  const shared = { permissions: { roles: null, isAdmin: () => true }, peers: new Set([peer]) };
  return { shared, peer };
}
test('handoff waits for a response still being prepared before accepting a quiet interval', async () => {
  const { shared, peer } = fixture();
  let delivered = false;
  const timer = setTimeout(() => { delivered = true; peer.syncServing = false; peer.servedAt = Date.now(); }, 230);
  try {
    assert.deepEqual(await handoff(shared, { quietMs: 10, timeoutMs: 1000 }), { reached: 1 });
    assert.equal(delivered, true);
  } finally { clearTimeout(timer); }
});
test('a stalled response cannot keep handoff open beyond its deadline', async () => {
  const { shared } = fixture(), started = Date.now();
  await handoff(shared, { quietMs: 10, timeoutMs: 120 });
  assert.ok(Date.now() - started < 1000);
});
