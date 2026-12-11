'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {room,connect,until}=require('./collabRoom');
const ai=require('../src/main/collab/vaultAi');
async function pair(t,run){const r=await room(t),a=await r.member('Alice',{'Note.md':'Shared note'}),b=await r.member('Bob',{}, {creator:false});b.aiHost={status:()=>({name:'Bob’s model',provider:'Local model'}),run};connect(a,b);await until(()=>ai.status(a).available);return {a,b};}
test('an ordinary member offers its model without exporting credentials or other chats',async t=>{
 let seen;const {a,b}=await pair(t,async(op,input,ctx)=>{seen={op,input,device:ctx.device};return {text:'Member model answer'};});
 const state=ai.status(a);assert.equal(state.models.length,1);assert.equal(state.models[0].host,b.device.publicKey.toString('hex'));
 const result=await ai.request(a,'ask',{message:'Question',history:[]},state.context);assert.equal(result.text,'Member model answer');assert.equal(seen.op,'ask');assert.deepEqual(seen.input.history,[]);assert.equal(seen.device,a.device.publicKey.toString('hex'));
 assert.equal(JSON.stringify(state).includes('secretKey'),false);
});
test('a policy change cancels a pending answer instead of delivering it into a new continuation',async t=>{
 let release,entered=false;const {a}=await pair(t,async()=>{entered=true;return new Promise(r=>release=r);});
 const pending=ai.request(a,'ask',{message:'Question'},ai.context(a));const rejected=assert.rejects(pending,/changed|disconnected/);await until(()=>entered);await a.changePermissions({memberPins:true});release({text:'Old answer'});await rejected;
});
test('no model is claimed when none is available, and model selection does not retarget silently',async t=>{
 const {a}=await pair(t,async()=>({text:'Answer'}));await assert.rejects(ai.request(a,'ask',{message:'Question',host:'f'.repeat(64)}),/offline/);
 const p=[...a.peers][0];p.close();assert.equal(ai.status(a).available,false);await assert.rejects(ai.request(a,'ask',{message:'Question'}),/offline/);
});
test('shared AI input validation rejects tool histories and oversized excerpts',()=>{
 assert.throws(()=>ai.validate({message:'Question',history:[{role:'tool',content:'run shell'}]}),/new AI chat/);assert.throws(()=>ai.validate({message:'Question',note:'x'.repeat(24001)}),/shorter note/);
});
