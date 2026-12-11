'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { room, connect, until } = require('./collabRoom');
test('availability signaled during an unfinished missing-blob send wakes the waiting peer once the send settles', async t => {
  const r = await room(t), a = await r.member('creator', { 'Anchor.md': 'anchor' }), b = await r.member('member');
  const link = connect(a, b); await until(() => link.pa.policy.ready && link.pb.policy.ready && link.pa.indexSynced && link.pb.indexSynced);
  let release, reached; const hold = new Promise(resolve => { release = resolve; }), missing = new Promise(resolve => { reached = resolve; });
  t.after(() => release());
  const read = a.bridge.readBlob.bind(a.bridge); let target, first = true;
  a.bridge.readBlob = async (id, unavailable) => {
    if (id === target && first) { first = false; unavailable?.(); reached(); await hold; return null; }
    return read(id, unavailable);
  };
  await a.write('Paper.pdf', '%PDF-ready'); await a.bridge.ensure('Paper.pdf');
  target = a.docs.live().find(([, e]) => e.path === 'Paper.pdf')[0]; await missing;
  await link.pa.blobAvailable(target);
  assert.equal(link.pa.deferredBlobs.has(target), true);
  release(); await until(async () => await b.read('Paper.pdf') === '%PDF-ready');
  assert.equal(link.pa.closed, false); assert.equal(link.pb.closed, false); assert.equal(link.pa.blobWakeups.size, 0);
});
