'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { room, connect, until } = require('./collabRoom');

test('a third member interrupted during permission verification catches up through a member without the creator', async t => {
  const r = await room(t);
  const a = await r.member('creator', { 'Note.md': 'start\n' });
  const b = await r.member('member');
  const first = connect(a, b);
  await until(() => b.permissions.ready && !b.permissions.busy);
  const c = await r.member('newcomer');
  let release, receiving = false;
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const accept = c.acceptBase.bind(c);
  c.acceptBase = async (...args) => { receiving = true; await gate; return accept(...args); };
  const joining = connect(a, c);
  await until(() => receiving);
  assert.equal(c.permissions.ready, false);
  assert.ok(c.online().length, 'connected presence does not mean permissions have activated');
  joining.close(); first.close();
  await a.close();
  // The original connection vanished before verification completed. A verified member
  // must supply everything needed on a new connection, without the creator online.
  connect(b, c); release();
  await until(() => c.permissions.ready && !c.permissions.busy);
  await until(() => b.members().some(m => m.device === c.device.publicKey.toString('hex')));
  assert.equal(c.permission('Note.md').allowed, true);
  const id = c.docs.live().find(([, e]) => e.path === 'Note.md')[0];
  const doc = await c.docs.text(id);
  const text = doc.getText('body');
  await c.applyLocal(id, (() => {
    const Y = require('yjs'), copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    const before = Y.encodeStateVector(copy);
    copy.getText('body').insert(text.length, 'new member edits\n');
    const update = Y.encodeStateAsUpdate(copy, before); copy.destroy(); return update;
  })(), 'renderer');
  await until(async () => (await b.read('Note.md')) === 'start\nnew member edits\n');
});
