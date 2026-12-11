'use strict';
const { room, connect, until } = require('./collabRoom');
const fixture = require('../contracts/workflow-v1.json');
const { personOf } = require('../src/main/collab/groups');
const crypto = require('node:crypto');
const operationId = () => crypto.randomUUID();
async function apply(w, action, fields = {}) {
  const h = fields.workflow ? w.head(fields.workflow) : null;
  return w.apply({ operationId: operationId(), action, expectedRevision: h?.record.plan.revision ?? null, ...fields });
}
function join(a, b) {
  const link = connect(a, b);
  link.pa.on('close', reason => { link.reasonA = reason; }); link.pb.on('close', reason => { link.reasonB = reason; });
  return link;
}
const dump = (members, links) => console.error(JSON.stringify({ members: members.map(s => ({ ready: s.permissions.ready, roster: s.roster.list().length, peers: s.peers.size, problems: s.problems?.map(e => e.message) })), links: links.map(l => [l.reasonA, l.reasonB]) }));
async function setup(t, n = 2) {
  const r = await room(t), a = await r.member('admin'); a.announce('Admin', 0);
  await a.runtime.work(async () => {});
  const members = [a], links = [], pairs = [];
  // Hyperswarm reconnects a dropped link and the peers resync; this room has no swarm, so do the same here.
  // (A peer that gets an update before the one it builds on closes the link; slower machines hit it.)
  const heal = () => { links.forEach((l, k) => { if (l.reasonA || l.reasonB) links[k] = join(...pairs[k]); }); return false; };
  for (let i = 1; i <= n; i++) {
    const b = await r.member(`member${i}`); b.announce(`Member ${i}`, i); members.push(b);
    pairs.push([a, b]); links.push(join(a, b));
    // Establish admissions before exercising workflow-specific races. The in-memory room
    // has no swarm reconnection loop to retry a connection during the initial checkpoint.
    try { await until(() => members.every(s => s.permissions.ready && s.roster.list().length === i + 1) || heal()); }
    catch (e) { console.error(`joining member ${i} of ${n}`); dump(members, links); throw e; }
  }
  try { await until(() => members.every(s => s.permissions.ready && s.roster.list().length === n + 1) || heal()); }
  catch (e) { dump(members, links); throw e; }
  await a.workflows.upgrade('test_generation', [], { directCreator: true, consumers: ['goals-v1', 'curricula-v1', 'overview-v1'] });
  await until(() => members.every(s => s.workflows.checkpoint) || heal());
  const plan = structuredClone(fixture.plan); plan.vault = a.id; plan.items[0].policy = 'assigned';
  await apply(a.workflows, 'create', { plan });
  await until(() => members.every(s => s.workflows.head(plan.id)) || heal());
  return { r, a, members, links, id: plan.id };
}
async function declare(s, id, value = 'complete', item = 'report') {
  const view = await s.workflows.inspect(id), slot = view.private.responsibilities.find(r => r.state === 'required' && r.item === item);
  return s.workflows.declareCompletion({ operationId: operationId(), workflow: id, expectedRevision: view.plan.revision,
    slot: slot.id, expectedRequirementRevision: slot.revision, value }, { directUser: true });
}
const person = s => personOf(s.roster.entry(s.device.publicKey.toString('hex')));
/** Links that reconnect when dropped, as Hyperswarm would: `link(a, b)`, then `heal()` inside an until(). */
function mesh() {
  const pairs = [], links = [];
  return {
    link(a, b) { pairs.push([a, b]); const l = join(a, b); links.push(l); return { close: () => links.forEach(x => x.close()) }; },
    heal() { links.forEach((l, k) => { if (l.reasonA || l.reasonB) links[k] = join(...pairs[k]); }); return false; },
  };
}
module.exports = { mesh, setup, apply, declare, operationId, person, room, connect, until, fixture };
