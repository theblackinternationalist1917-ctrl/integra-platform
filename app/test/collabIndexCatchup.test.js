'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { room, connect, until } = require('./collabRoom');

test('a live index delta with missing dependencies requests signed full state and keeps the connection', async t => {
  const r = await room(t), a = await r.member('creator', { 'Anchor.md': 'anchor' }), b = await r.member('member');
  const link = connect(a, b);
  await until(() => link.pa.policy.ready && link.pb.policy.ready && link.pa.indexSynced && link.pb.indexSynced);
  await Promise.all([a.runtime.work(() => {}), b.runtime.work(() => {})]);
  await until(() => link.pa.pending.size === 0 && link.pb.pending.size === 0);
  const publish = link.pa.states.publish.bind(link.pa.states); let dropped = false, snapshots = 0;
  link.pa.states.publish = (type, header, payload) => {
    if (type === 'UPDATE' && header.doc === 'index' && !dropped) { dropped = true; return; }
    if (type === 'SYNC2' && header.doc === 'index') snapshots++;
    return publish(type, header, payload);
  };
  const parent = a.docs.add('Parent.md', 'text'), child = a.docs.add('Parent.md/Sub.md', 'text');
  (await a.docs.text(parent)).getText('body').insert(0, 'parent bytes');
  (await a.docs.text(child)).getText('body').insert(0, 'child bytes');
  await until(() => dropped && b.docs.entry(parent) && b.docs.entry(child));
  await until(async () => await b.read('Parent (2).md') === 'parent bytes' && await b.read('Parent.md/Sub.md') === 'child bytes');
  assert.ok(snapshots > 0); assert.equal(link.pb.closed, false);
  assert.equal(Boolean(b.docs.index.store.pendingStructs || b.docs.index.store.pendingDs), false);
});
