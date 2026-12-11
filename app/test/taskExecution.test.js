'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { TaskStore } = require('../src/main/tasks');
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-task-execution-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const store = new TaskStore(path.join(base, 'private'));
  await store.journal(root, 'task', { type: 'begin', assignment: 'main', objective: 'Prepare report' });
  return { root, store };
}
test('steering and execution plans persist without replacing the original objective', async t => {
  const {root,store} = await fixture(t);
  await store.journal(root,'task',{type:'plan',steps:[{title:'Compare sources',state:'running'}]});
  await store.journal(root,'task',{type:'steer',id:'direction',message:'Focus on primary sources'});
  await store.journal(root,'task',{type:'state',assignment:'main',state:'completed',steering_seen:[]});
  let record=await store.read(root,'task');assert.equal(record.state,'incomplete');assert.equal(record.objective,'Prepare report');
  assert.equal(record.plan[0].title,'Compare sources');assert.equal(record.steering[0].message,'Focus on primary sources');
  await store.journal(root,'task',{type:'state',assignment:'main',state:'completed',steering_seen:['direction']});
  record=await store.read(root,'task');assert.equal(record.state,'completed');
  await assert.rejects(store.journal(root,'task',{type:'steer',id:'late',message:'Too late'}),/not running/);
});
test('configured request limits remain fixed until explicitly extended', async t => {
  const {root,store} = await fixture(t);
  await store.journal(root,'task',{type:'limits',budget:{max_requests:12}});
  await store.journal(root,'task',{type:'limits',budget:{max_requests:100}});
  assert.equal((await store.read(root,'task')).budget.max_requests,12);
  await store.journal(root,'task',{type:'limits',budget:{max_requests:24},extend:true});
  const record=await store.read(root,'task');assert.equal(record.budget.max_requests,24);assert.equal(record.request_chunk,12);
  await assert.rejects(store.journal(root,'task',{type:'limits',budget:{max_requests:-1}}),/Invalid/);
});
test('exact helper input is kept for recovery and detached from callers', async t => {
  const {root,store} = await fixture(t), spec={task:'Analyze',instructions:'Compare evidence',prompt:'Source text'};
  await store.journal(root,'task',{type:'child.begin',child_id:'helper',kind:'worker',objective:'Analyze',binding:'binding',capabilities:['private_draft'],spec});
  spec.prompt='Changed';const record=await store.read(root,'task');assert.equal(record.children.helper.spec.prompt,'Source text');
});
