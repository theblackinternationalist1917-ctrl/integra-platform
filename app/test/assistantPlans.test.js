'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { GoalStore } = require('../src/main/goals/store');
const { generatedPlan, assistantPlans } = require('../src/main/goals/generatedPlan');
const made = { title:'Move house',summary:'Prepare and move',branches:[{title:'Prepare',summary:'Get ready',
  goals:[{title:'Pack',detail:'Label boxes',kind:'task',offset_days:3,sources:['Notes'],children:[]}]}] };

test('assistant plans persist in Goals, keep material, and participate in normal progress and dates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'integra-plan-'));
  try {
    const store = new GoalStore(dir); let changes = 0;
    const create = assistantPlans({store,changed:()=>changes++})['goals.create'];
    const saved = await create({plan:made,request:'Move house',sources:[{name:'Notes',text:'Label boxes'}]});
    const reopened = new GoalStore(dir), [plan] = await reopened.list();
    assert.equal(saved.id,plan.id); assert.equal(changes,1); assert.equal(plan.mode,'ai');
    assert.ok(plan.children[0].ordered); assert.match(plan.children[0].children[0].due,/^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(await reopened.material(plan.id),[{name:'Notes',text:'Label boxes'}]);
    plan.children[0].children[0].status='done'; await reopened.save(plan);
    assert.equal((await new GoalStore(dir).list())[0].children[0].children[0].status,'done');
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('plan dates use the local calendar across month boundaries, and model IDs cannot overwrite plans', () => {
  const plan = generatedPlan({...made,id:'existing'},'Move',{},new Date(2026,9,30,12));
  assert.equal(plan.children[0].children[0].due,'2026-11-02');
  assert.equal(plan.id,undefined); assert.equal(plan.children[0].children[0].status,undefined);
});

test('the engine\'s branch and goal ids survive, so a later partial update can name the same node', () => {
  const provided = { ...made, branches: [{ id:'branch0001', title:'Prepare', summary:'Get ready',
    goals: [{ id:'goal000001', title:'Pack', detail:'Label boxes', kind:'task', offset_days:3,
      sources:[], children:[], position:{ x:5, y:6 } }] }] };
  const plan = generatedPlan(provided,'Move');
  assert.equal(plan.id,undefined);
  assert.equal(plan.children[0].id,'branch0001');
  assert.equal(plan.children[0].children[0].id,'goal000001');
  assert.deepEqual(plan.canvas.positions.goal000001,{ x:5, y:6 });
  const clashing = { ...provided, branches: [{ ...provided.branches[0],
    goals: [provided.branches[0].goals[0], { ...provided.branches[0].goals[0] }] }] };
  const twice = generatedPlan(clashing,'Move');
  assert.notEqual(twice.children[0].children[0].id,twice.children[0].children[1].id);
});

test('the assistant can see the plans already in Goals — by id, or by title', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-plan-'));
  try {
    const store=new GoalStore(dir), bridge=assistantPlans({store});
    assert.deepEqual(await bridge['goals.list'](),{plans:[],note:'No plans are saved yet.'});
    const saved=await bridge['goals.create']({plan:made,request:'Move house'});
    const [row]=(await bridge['goals.list']()).plans;
    assert.equal(row.plan,saved.id); assert.equal(row.title,'Move house');
    assert.deepEqual(row.branches,['Prepare']); assert.equal(row.goals,1);
    assert.equal(row.done,0); assert.equal(row.problem_sets,0);
    assert.match(row.next_due,/^\d{4}-\d{2}-\d{2}$/);
    const detail=await bridge['goals.read']({plan:saved.id});
    assert.equal(detail.plan.title,'Move house'); assert.equal(detail.plan.request,'Move house');
    assert.deepEqual(detail.plan.branches[0].goals.map(g=>[g.title,g.kind,g.status]),[['Pack','task','open']]);
    assert.match(detail.plan.branches[0].goals[0].due,/^\d{4}-\d{2}-\d{2}$/);
    assert.equal((await bridge['goals.read']({plan:'move HOUSE'})).plan.title,'Move house');
    assert.match((await bridge['goals.read']({plan:'nothing here'})).error,/No plan matches/);
    assert.match((await bridge['goals.read']({plan:''})).error,/Give the plan id/);
    await bridge['goals.create']({plan:{...made,title:'Move house again'},request:'Move'});
    assert.match((await bridge['goals.read']({plan:'Move house'})).error,/More than one plan matches/);
    const plan=(await store.list()).find(p=>p.id===saved.id);
    plan.children[0].children[0].status='done'; await store.save(plan);
    assert.equal((await bridge['goals.list']()).plans.find(p=>p.plan===saved.id).done,1);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('malformed and oversized plans and expired sessions save nothing', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-plan-'));
  try {
    const store=new GoalStore(dir), create=assistantPlans({store})['goals.create'];
    await assert.rejects(create({plan:{...made,branches:[]},request:'Move'}),/branches/);
    const bad=structuredClone(made); bad.branches[0].goals[0].offset_days=-1;
    await assert.rejects(create({plan:bad,request:'Move'}),/goal/);
    await assert.rejects(create({plan:made,request:'Move',sources:[{name:'N',text:'x'.repeat(120001)}]}),/material/);
    await assert.rejects(create({plan:made,request:'Move'},()=>{throw new Error('Session expired');}),/expired/);
    assert.deepEqual(await store.list(),[]);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});


test('assistant reads nested sequence order and actual locks, and counts standalone canvas goals', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-plan-read-'));
  try {
    const store=new GoalStore(dir), bridge=assistantPlans({store});
    const saved=await store.save({title:'Manual canvas',children:[{title:'Standalone',kind:'milestone'},
      {title:'Branch',ordered:false,children:[{title:'Nested steps',ordered:true,children:[
        {title:'First',status:'open'},{title:'Second',status:'open'}]}]}]});
    const [row]=(await bridge['goals.list']()).plans;
    assert.equal(row.goals,4,'standalone canvas goals count too');
    const {plan}=await bridge['goals.read']({plan:saved.id});
    assert.equal(plan.branches[0].kind,'milestone');
    assert.equal(plan.branches[0].status,'open');
    assert.equal(plan.branches[1].ordered,false,'unordered branches are not reported as ordered');
    const nested=plan.branches[1].goals[0];
    assert.equal(nested.ordered,true);
    assert.equal(nested.parent_id,plan.branches[1].id);
    assert.deepEqual(nested.children.map(n=>[n.sequence_index,n.parent_id,n.locked]),[
      [0,nested.id,false],[1,nested.id,true]]);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});
