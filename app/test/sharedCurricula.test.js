'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const groups = require('../src/main/collab/groups');
const { CourseStore } = require('../src/main/goals/courses');
const { SharedCurricula } = require('../src/main/curricula/shared');
const { setup, declare, until, person } = require('./workflowSupport');

const options = s => ({ device: s.device, members: s.roster.list(), isAdmin: d => s.permissions.isAdmin(d) });
const sample = async () => JSON.parse(await fs.readFile(path.join(__dirname, '../src/main/goals/sampleCourse.json'), 'utf8'));
async function curricula(t, s) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-curricula-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const courses = new CourseStore(path.join(dir, 'personal'));
  return { courses, shared: new SharedCurricula({ workflows: { current: async () => s.workflows }, courses, dataDir: dir }) };
}
const units = view => Object.values(view.shared.units).map(u => u.ready);

test('a published Fixed course reaches the group: keys stay out of the page, study stays private, each person declares their own part', async t => {
  const { a, members: [, b, c] } = await setup(t);
  const group = groups.saveGroup(a.docs.index, { name: 'Study circle', people: [person(b), person(c)], ...options(a) });
  await until(() => groups.readGroups(b.docs.index).length === 1 && groups.readGroups(c.docs.index).length === 1);
  const admin = await curricula(t, a), learner = await curricula(t, b), other = await curricula(t, c);
  const added = await admin.courses.add(await sample());
  await assert.rejects(() => learner.shared.publish({ operationId: 'member_try', course: added.id, group }), /Only administrators/);
  const { id } = await admin.shared.publish({ operationId: 'publish_circle', course: added.id, group });
  // Retrying the same operation finishes nothing twice.
  assert.deepEqual(await admin.shared.publish({ operationId: 'publish_circle', course: added.id, group }), { id });
  assert.equal(Object.values(a.workflows.storage.data.records).filter(r => r.kind === 'content').length, 1);
  await until(() => b.workflows.content(id) && c.workflows.content(id));

  const listed = await learner.shared.list();
  assert.equal(listed.curricula.length, 1);
  assert.deepEqual([listed.curricula[0].assigned, listed.curricula[0].groupName, listed.curricula[0].mode, listed.curricula[0].units], [true, 'Study circle', 'fixed', 3]);
  assert.equal((await admin.shared.list()).curricula[0].assigned, false, 'an administrator outside the group browses it');

  let view = await learner.shared.open(id);
  assert.equal(view.course.id, id);
  const practice = view.course.units[0].items.find(i => i.kind === 'practice');
  assert.ok(practice.questions.every(q => q.answer === undefined && q.key === undefined), 'the page never receives answer keys');
  // Studying — even passing — is private and declares nothing.
  await learner.shared.step(id, view.course.units[0].items[0].id, 0, true);
  assert.ok((await learner.shared.open(id)).progress.lessons[view.course.units[0].items[0].id].done);
  assert.equal((await other.shared.open(id)).progress.lessons[view.course.units[0].items[0].id], undefined);
  assert.equal(a.workflows.events.size, 0);

  // Study ahead: B finishes the last unit first. Their part persists; the group phase waits for C.
  const last = view.course.units.at(-1).items.map(i => i.id);
  await learner.shared.prepare(id);
  await until(() => b.workflows.head(id).grants.filter(g => g.slot && last.includes(g.item)).length >= last.length);
  for (const item of last) await declare(b, id, 'complete', item);
  view = await learner.shared.open(id);
  assert.ok(last.every(item => view.shared.items[item].mine.state === 'complete' && !view.shared.items[item].group));
  assert.deepEqual(units(view), [false, false, false]);
  await other.shared.prepare(id);
  await until(() => c.workflows.head(id).grants.filter(g => last.includes(g.item)).length >= last.length * 2);
  for (const item of last) await declare(c, id, 'complete', item);
  await until(async () => units(await learner.shared.open(id)).join() === 'false,false,true');
  assert.ok(last.every(item => view.shared.items[item]) && (await other.shared.open(id)).shared.items[last[0]].group);
});

test('drafts, foreign groups and mismatched content are refused', async t => {
  const { a } = await setup(t, 1);
  const admin = await curricula(t, a);
  const draft = await admin.courses.add({ ...(await sample()), id: 'draft-course', status: 'draft' });
  await assert.rejects(() => admin.shared.publish({ operationId: 'draft_op', course: draft.id }), /approve/);
  const ready = await admin.courses.add(await sample());
  await assert.rejects(() => admin.shared.publish({ operationId: 'nowhere_op', course: ready.id, group: 'missing' }), /active group/);
  const { id } = await admin.shared.publish({ operationId: 'vault_op', course: ready.id });
  const course = structuredClone(a.workflows.content(id)); course.units[0].items[0].id = 'renamed';
  const { envelope } = require('../src/main/workflows/crypto');
  const record = envelope(a, 'content', { workflow: id, sequence: 1, course });
  const result = await a.workflows.storage.serial(() => a.workflows.ingest(record, { local: true }));
  assert.match(result.reason, /does not match/);
  assert.equal(a.workflows.contents.get(id).sequence, 0);
});

test('clients that cannot read shared course content are refused once a vault has some', async t => {
  const { duplexPair } = require('node:stream'), crypto = require('node:crypto');
  const { encode, FrameReader } = require('../src/main/collab/wire');
  const { r, a } = await setup(t, 0);
  const admin = await curricula(t, a);
  await admin.shared.publish({ operationId: 'vault_course', course: (await admin.courses.add(await sample())).id });
  const b = await r.member('older_curricula_client'); b.announce('Older client', 1);
  const [x, y] = duplexPair(), handshakeHash = crypto.randomBytes(64), write = y.write.bind(y);
  y.write = (buffer, ...args) => {
    if (buffer[4] === 1) { const [frame] = new FrameReader().push(buffer); delete frame.header.curricula; return write(encode('AUTH', frame.header), ...args); }
    return write(buffer, ...args);
  };
  const pa = a.attach(x, { remoteKey: b.device.publicKey, handshakeHash });
  const pb = b.attach(y, { remoteKey: a.device.publicKey, handshakeHash });
  let reason; pa.on('close', value => { reason = value; }); await until(() => pa.closed);
  assert.equal(pa.authed, false); assert.match(reason, /Update Integra to use shared curricula/);
  assert.equal(b.workflows.contents.size, 0); pb.close();
});
