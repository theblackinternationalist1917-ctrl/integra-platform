'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {TaskStore} = require('../src/main/tasks');

test('partial grouped decisions survive a fresh task store and refinements replace only pending membership', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-group-review-'));
  const vault = path.join(base, 'vault'); await fs.mkdir(vault);
  t.after(() => fs.rm(base, {recursive:true,force:true}));
  let store = new TaskStore(path.join(base, 'private'));
  await store.journal(vault, 'task', {type:'begin', assignment:'turn', objective:'Update two notes'});
  const group = {id:'group1',objective:'Same change',size:2};
  for (const [id, name] of [['p1','A.md'],['p2','B.md']]) {
    await store.journal(vault, 'task', {type:'proposal',proposal_id:id,proposal:{path:name,change_set:group}});
  }
  await store.journal(vault, 'task', {type:'decision',proposal_id:'p1',status:'accepted'});
  await store.journal(vault, 'task', {type:'proposal',proposal_id:'p3',proposal:{path:'B.md',change_set:group}});
  await store.journal(vault, 'task', {type:'decision',proposal_id:'p2',status:'refused'});
  store = new TaskStore(path.join(base, 'private'));
  const saved = await store.read(vault, 'task');
  assert.equal(saved.change_sets.group1.members['A.md'].status,'accepted');
  assert.deepEqual(saved.change_sets.group1.members['B.md'], {path:'B.md',proposal_id:'p3',status:'pending'});
  await store.journal(vault, 'task', {type:'decision',proposal_id:'p3',status:'refused'});
  assert.equal((await store.read(vault,'task')).change_sets.group1.members['B.md'].status,'refused');
});
