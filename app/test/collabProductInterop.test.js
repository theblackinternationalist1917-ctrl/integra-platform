'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const recovery = require('../src/main/collab/discontinuity');
const { policyId } = require('../src/main/collab/permissions');
const { room, connect, until } = require('./collabRoom');
const liteRoot = process.env.INTEGRA_LITE_ROOT;
const enabled = { skip: !liteRoot && 'Set INTEGRA_LITE_ROOT to run the two-product integration' };

// These are shipped from full Integra into Lite together. An integration run fails on drift.
const protocolFiles = ['discontinuity', 'peer', 'peerContinuity', 'peerPolicy', 'permissionRuntime',
  'permissions', 'chat', 'groupChat', 'voice', 'recoveryCopies', 'contentAccess', 'recoveryArchive', 'service', 'serviceRecovery', 'serviceSwarm', 'shared', 'sharedContinuity', 'wire'];

test('full Integra and Lite ship identical recovery protocol modules', enabled, async () => {
  for (const name of protocolFiles) {
    const rel = `src/main/collab/${name}.js`;
    const [full, lite] = await Promise.all([fs.readFile(path.join(__dirname, '..', rel)), fs.readFile(path.join(liteRoot, rel))]);
    assert.ok(full.equals(lite), `Protocol drift: ${rel}`);
  }
});

test('full Integra creator recovers a mixed full/Lite group on the original connections', enabled, async t => {
  const { SharedVault: LiteSharedVault } = require(path.join(liteRoot, 'src/main/collab/shared'));
  const r = await room(t), a = await r.member('full-creator', { 'Plan.md': 'start\n' });
  const initial = await r.member('lite-member', {}, { creator: false });
  await initial.close();
  const b = new LiteSharedVault({ ...initial, previous: [], sweepMs: 700 });
  r.members[r.members.indexOf(initial)] = b;
  await b.open(); b.read = initial.read; b.write = initial.write;
  const c = await r.member('full-member', {}, { creator: false });
  const ab = connect(a, b), ac = connect(a, c), bc = connect(b, c);
  await until(async () => await b.read('Plan.md') === 'start\n' && await c.read('Plan.md') === 'start\n');
  await a.changePermissions({ admins: [b.device.publicKey.toString('hex')] });
  await until(() => [a, b, c].every(m => m.permissions.ready && m.permissions.hash === a.permissions.hash));
  ab.close(); ac.close(); bc.close();
  await Promise.all([ab.pa, ab.pb, ac.pa, ac.pb, bc.pa, bc.pb].map(p => p.chain));
  await a.changePermissions({ readOnly: [] });
  await b.changePermissions({ memberPins: true });
  const reunited = connect(a, b);
  await until(() => a.permissions.conflicted && b.permissions.conflicted);
  const chosen = a.permissions.heads.get([...a.permissions.heads.keys()].sort()[0]);
  const record = recovery.makeContinuation({ shared: a, incident: recovery.newIncidentId(),
    packet: { roles: a.permissions.roles, heads: [chosen] },
    retired: [...a.permissions.heads.keys()].filter(id => id !== policyId(chosen)) });
  await a.adoptContinuation(record);
  await until(() => a.permissions.ready && b.permissions.ready && b.continuation === 1
    && reunited.pa.policy.ready && reunited.pb.policy.ready);
  assert.equal(reunited.pa.closed, false); assert.equal(reunited.pb.closed, false);
  connect(a, c);
  await until(() => c.continuation === 1 && c.permissions.ready);
  await b.write('Plan.md', 'Lite writes after recovery\n');
  await until(async () => await a.read('Plan.md') === 'Lite writes after recovery\n'
    && await c.read('Plan.md') === 'Lite writes after recovery\n');
  await a.write('Plan.md', 'Full Integra writes after recovery\n');
  await until(async () => await b.read('Plan.md') === 'Full Integra writes after recovery\n'
    && await c.read('Plan.md') === 'Full Integra writes after recovery\n');
  const fullChat = require('../src/main/collab/chat'), liteChat = require(path.join(liteRoot, 'src/main/collab/chat'));
  const voice = {mime:'audio/webm',duration:1000,data:Buffer.from([26,69,223,163,0,0,0,0]).toString('base64')};
  fullChat.writeMessage(a.docs.index,a.id,a.device,{id:'a'.repeat(32),text:'',voice,by:'Full'});
  await until(()=>liteChat.readChat(b.docs.index,b.id).some(m=>m.id==='a'.repeat(32)));
  liteChat.writeMessage(b.docs.index,b.id,b.device,{id:'b'.repeat(32),text:'',voice,by:'Lite'});
  await until(()=>fullChat.readChat(a.docs.index,a.id).some(m=>m.id==='b'.repeat(32)));
  assert.deepEqual(liteChat.readChat(b.docs.index,b.id).find(m=>m.id==='a'.repeat(32)).voice,voice);
  assert.deepEqual(fullChat.readChat(a.docs.index,a.id).find(m=>m.id==='b'.repeat(32)).voice,voice);
  assert.equal(a.id, b.id); assert.equal(b.id, c.id);
});
