'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),Y=require('yjs');
const chat=require('../src/main/collab/chat'),groups=require('../src/main/collab/groupChat'),keys=require('../src/main/collab/keys');
const {requireVoice}=require('../src/main/collab/voice');
const voice={mime:'audio/webm',duration:1200,data:Buffer.from([26,69,223,163,0,0,0,0]).toString('base64')};
const id='1'.repeat(32),vault='2'.repeat(32),device=keys.newSigningPair();
test('voice bytes and duration are signed, cannot change, and cannot cross vaults',()=>{
 const doc=new Y.Doc(),before=new Y.Doc();const m=chat.writeMessage(doc,vault,device,{id,text:'',voice,by:'Alice'});assert.deepEqual(m.voice,voice);
 const raw=doc.getMap('chat').get(id);assert.equal(chat.readMessage('3'.repeat(32),id,raw),null);
 assert.equal(chat.readMessage(vault,id,{...raw,voice:{...voice,duration:20}}),null);
 chat.validateChat(before,doc,{vaultId:vault});assert.throws(()=>chat.validateChat(before,doc,{vaultId:vault,locked:true}),/locked/);
 const edited=new Y.Doc();Y.applyUpdate(edited,Y.encodeStateAsUpdate(doc));edited.getMap('chat').set(id,{...raw,voice:{...voice,duration:200}});assert.throws(()=>chat.validateChat(doc,edited,{vaultId:vault}),/changed/);
});
test('group voice is encrypted and only the correct group key opens it',()=>{
 const doc=new Y.Doc(),key=keys.newVaultKey(),group='4'.repeat(32);
 groups.writeGroupMessage(doc,vault,device,{id,groupId:group,epoch:0,key,text:'',voice,by:'Alice',groups:new Set([group])});
 const raw=doc.getMap('groupChat').get(id);assert.equal(raw.voice,true);assert.equal(JSON.stringify(raw).includes(voice.data),false);
 assert.deepEqual(groups.readGroupChat(doc,vault,group,()=>key)[0].voice,voice);
 assert.deepEqual(groups.readGroupChat(doc,vault,group,()=>keys.newVaultKey()),[]);
 assert.deepEqual(groups.readGroupChat(doc,'5'.repeat(32),group,()=>key),[]);
 groups.validateGroupChat(new Y.Doc(),doc,{vaultId:vault,groups:new Set([group])});
 const checkpoint=new Y.Doc();groups.copyGroupChat(doc,checkpoint);assert.deepEqual(groups.readGroupChat(checkpoint,vault,group,()=>key)[0].voice,voice);
});
test('voice rejects forged formats, oversized data and unbounded metadata',()=>{
 for(const value of [{...voice,mime:'text/html'},{...voice,duration:60001},{...voice,data:Buffer.alloc(262145).toString('base64')},{...voice,data:'AAAA'},{...voice,extra:true}])assert.throws(()=>requireVoice(value),/Record/);
});
const {room,connect,until}=require('./collabRoom');
const {registerVoiceIpc}=require('../src/main/collabVoiceIpc');
const {channelState,myGroups,blocked}=require('../src/main/collabChatIpc');
test('voice synchronizes through peers, remains after restart, and retries are idempotent',async t=>{
 const r=await room(t),a=await r.member('Alice',{'Plan.md':'start'}),b=await r.member('Bob',{}, {creator:false});connect(a,b);await until(()=>a.permissions.ready&&b.permissions.ready&&a.permissions.hash===b.permissions.hash);
 const callbacks=new Map(),service={live:()=>a,registry:{read:async()=>({alias:'Alice'})}};
 registerVoiceIpc({ipcMain:{handle:(n,f)=>callbacks.set(n,f)},service,current:async()=>({id:a.id,shared:a}),channelState,myGroups,blocked});
 const state=channelState(a,a.id),request={id,vault:a.id,channel:'',voice,context:state.voiceContext};
 const remember=a.runtime.evidence.remember.bind(a.runtime.evidence);let release,entered;const waiting=new Promise(r=>{entered=r;});
 a.runtime.evidence.remember=async(...args)=>{entered();await new Promise(r=>{release=r;});return remember(...args);};
 let acknowledged=false;const sending=callbacks.get('collab:voice')(null,request).then(()=>{acknowledged=true;});await waiting;
 assert.equal(acknowledged,false);release();await sending;a.runtime.evidence.remember=remember;
 await callbacks.get('collab:voice')(null,request);
 assert.equal(chat.readChat(a.docs.index,a.id).length,1);await until(()=>chat.readChat(b.docs.index,b.id).length===1);
 assert.deepEqual(chat.readChat(b.docs.index,b.id)[0].voice,voice);
 await assert.rejects(callbacks.get('collab:voice')(null,{...request,context:{...request.context,continuation:8}}),/changed/);
 const original=service.registry.read;service.registry.read=async()=>{a.permissions.busy=true;return {alias:'Alice'};};
 await assert.rejects(callbacks.get('collab:voice')(null,{...request,id:'7'.repeat(32)}),/changed/);a.permissions.busy=false;service.registry.read=original;
 let groupEpoch=0;registerVoiceIpc({ipcMain:{handle:(n,f)=>callbacks.set(n,f)},service,current:async()=>({id:a.id,shared:a}),channelState,myGroups:()=>[{id:'9'.repeat(32),epoch:groupEpoch}],blocked});
 service.registry.read=async()=>{groupEpoch++;return {alias:'Alice'};};await assert.rejects(callbacks.get('collab:voice')(null,{...request,id:'8'.repeat(32),channel:'9'.repeat(32),context:{...request.context,groupEpoch:0}}),/changed/);service.registry.read=original;
 await a.close();r.members.splice(r.members.indexOf(a),1);const back=await r.member('Alice',{}, {device:a.device,credential:a.credential,creator:true});assert.deepEqual(chat.readChat(back.docs.index,back.id)[0].voice,voice);
});
