'use strict';
/*
 * The incident the shared-vault recovery work starts from: creator A and members B and C
 * are writing together; A disconnects; B and C carry on under the ordinary offline rules;
 * A rejoins. Nothing here injects a discontinuity — this is the healthy path, and it must
 * reconcile by itself. The tests that follow it are the ones that establish whether a break
 * is real before any recovery state is entered.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const keys = require('../src/main/collab/keys');
const { until, room, connect } = require('./collabRoom');

const textOf = async (m, rel) => {
  const id = m.docs.live().find(([, e]) => e.path === rel)?.[0];
  return id ? (await m.docs.text(id)).getText('body').toString() : null;
};

/** Everyone's view of every note, for a convergence check that names what differs. */
async function views(members) {
  const out = {};
  for (const m of members) {
    const name = m.label;
    out[name] = {};
    // CRDT map iteration order may differ after restart even when note contents agree.
    for (const [, entry] of m.docs.live().sort((a, b) => a[1].path.localeCompare(b[1].path))) out[name][entry.path] = await textOf(m, entry.path);
  }
  return out;
}

async function converged(members) {
  const seen = await views(members);
  const first = JSON.stringify(seen[members[0].label]);
  return members.every((m) => JSON.stringify(seen[m.label]) === first) ? seen : null;
}

/** Poll until everyone agrees, returning the shared view. */
async function settled(members, ms) {
  let seen = null;
  await until(async () => { seen = await converged(members); return Boolean(seen); }, ms);
  return seen;
}

test('A, B and C write together; A leaves and returns; the vault reconciles by itself', async (t) => {
  const r = await room(t);
  const aDevice = keys.newSigningPair();
  const a = await r.member('alice', { 'Plan.md': 'plan one\n' }, { device: aDevice });
  a.label = 'A';
  const b = await r.member('bob', {}, { creator: false });
  b.label = 'B';
  const c = await r.member('carol', {}, { creator: false });
  c.label = 'C';

  const ab = connect(a, b), ac = connect(a, c), bc = connect(b, c);
  await until(async () => (await b.read('Plan.md')) === 'plan one\n' && (await c.read('Plan.md')) === 'plan one\n');
  await until(() => b.permissions.ready && c.permissions.ready);

  // All three edit while connected.
  await b.write('Plan.md', 'plan one\nfrom B\n');
  await c.write('From C.md', 'carol was here\n');
  await until(async () => (await a.read('From C.md')) === 'carol was here\n');
  await until(async () => (await textOf(a, 'Plan.md'))?.includes('from B'));

  // A disconnects: the links drop, then the app closes. B and C keep working together.
  ab.close(); ac.close();
  await a.close();
  r.members.splice(r.members.indexOf(a), 1);

  await b.write('Plan.md', 'plan one\nfrom B\nand B again while A is away\n');
  await c.write('From C.md', 'carol was here\nand again\n');
  await until(async () => (await textOf(b, 'From C.md'))?.includes('and again'));
  await until(async () => (await textOf(c, 'Plan.md'))?.includes('and B again'));

  // A rejoins on the same device and the same folder, as a restart would.
  const back = await r.member('alice', {}, { device: aDevice, creator: true });
  back.label = 'A';
  connect(back, b); connect(back, c);

  // Agreement can briefly describe an intermediate checkpoint while another note catches up.
  // Require the actual edits as well as agreement, rather than sampling the first equal views.
  await until(async () => { const view = await converged([back,b,c]); return view
    && view.A['Plan.md']?.includes('and B again while A is away') && view.A['From C.md']?.includes('and again'); });
  const state = await settled([back, b, c]);
  assert.ok(state, 'all three hold the same notes');
  assert.match(state.A['Plan.md'], /and B again while A is away/, 'A caught up on the work done while away');
  assert.match(state.A['From C.md'], /and again/);
  await until(async () => (await back.read('Plan.md')) === state.A['Plan.md'], 'A\'s folder matches too');
  assert.equal(back.disabled, undefined, 'A is still a member');
  assert.equal(back.authorityConflict, undefined, 'no authority conflict');
});

test('a reconnect that only lost the link does not need a restart to reconcile', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Plan.md': 'plan one\n' });
  a.label = 'A';
  const b = await r.member('bob', {}, { creator: false });
  b.label = 'B';
  const c = await r.member('carol', {}, { creator: false });
  c.label = 'C';

  const ab = connect(a, b), ac = connect(a, c), bc = connect(b, c);
  await until(async () => (await b.read('Plan.md')) === 'plan one\n' && (await c.read('Plan.md')) === 'plan one\n');

  // The link between A and B drops; A keeps talking to C, who relays.
  ab.close();
  await b.write('From B.md', 'b was here\n');
  await until(async () => (await a.read('From B.md')) === 'b was here\n', 15000);

  // And back again: a second link between the same pair, as a swarm reconnect makes.
  connect(a, b);
  await until(async () => (await c.read('Plan.md')) === 'plan one\n');
  const state = await settled([a, b, c]);
  assert.ok(state);
  bc.close(); ac.close();
});


test('all devices log out; Bob reopens and edits alone; returning members catch up without the creator coordinating', async t => {
  const r=await room(t), a=await r.member('Alice',{'Plan.md':'start\n'}), b=await r.member('Bob',{}, {creator:false}), c=await r.member('Carol',{}, {creator:false});
  const links=[connect(a,b),connect(b,c)];
  await until(async()=>await c.read('Plan.md')==='start\n');
  for(const link of links)link.close();
  for(const member of [a,b,c]){await member.close();r.members.splice(r.members.indexOf(member),1);}
  const bob=await r.member('Bob',{}, {device:b.device,credential:b.credential,creator:false});
  await bob.write('Plan.md','Bob worked while everyone was away\n');
  await until(async()=>await textOf(bob,'Plan.md')==='Bob worked while everyone was away\n');
  const carol=await r.member('Carol',{}, {device:c.device,credential:c.credential,creator:false});
  connect(bob,carol);
  await until(async()=>await carol.read('Plan.md')==='Bob worked while everyone was away\n');
  assert.equal(carol.continuity().verified,false,'creator absence alone is not a recovery incident');
  const alice=await r.member('Alice',{}, {device:a.device,credential:a.credential,creator:true});
  connect(carol,alice);
  await until(async()=>await alice.read('Plan.md')==='Bob worked while everyone was away\n');
  for(const member of [bob,carol,alice]){assert.equal(member.continuation,0);assert.equal(member.continuity().verified,false);}
});
