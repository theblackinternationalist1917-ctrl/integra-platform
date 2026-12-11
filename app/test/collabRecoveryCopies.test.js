'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { room, connect, until } = require('./collabRoom');
const { CollabService } = require('../src/main/collab/service');
const { SharedVault } = require('../src/main/collab/shared');
const copies = require('../src/main/collab/recoveryCopies');
const text = async (s,name='Plan.md') => { const id=s.docs.live().find(([,e])=>e.path===name)?.[0];return id?(await s.docs.text(id)).getText('body').toString():null; };
function service(s) {
 const out=new EventEmitter();out.open=new Map([[s.id,{shared:s}]]);out.paused=new Map();out.registry={read:async()=>({vaults:{[s.id]:{root:s.root}}}),problem:async()=>null};
 for(const n of ['recoveryState','recoveryCapture','recoveryChoose','recoveryInspect'])out[n]=CollabService.prototype[n];return out;
}
test('three real peer copies can be compared and Bob’s latest version continued without remaking the vault',async t=>{
 const r=await room(t),a=await r.member('Alice',{'Plan.md':'start\n'}),b=await r.member('Bob',{}, {creator:false}),c=await r.member('Carol',{}, {creator:false});
 a.announce('Alice',0);b.announce('Bob',1);c.announce('Carol',2);
 const links=[connect(a,b),connect(a,c),connect(b,c)];
 await until(async()=>await b.read('Plan.md')==='start\n'&&await c.read('Plan.md')==='start\n');
 await a.changePermissions({admins:[b.device.publicKey.toString('hex')]});
 await until(()=>[a,b,c].every(s=>s.permissions.ready&&s.permissions.hash===a.permissions.hash));
 for(const l of links)l.close();await Promise.all(links.flatMap(l=>[l.pa.chain,l.pb.chain]));
 await a.write('Plan.md','Alice version\n');await b.write('Plan.md','Bob version to continue\n');await b.write('Extra.md','Bob’s new note\n');await c.write('Plan.md','Carol version\n');
 await until(async()=>await text(a)==='Alice version\n'&&await text(b)==='Bob version to continue\n'&&await text(b,'Extra.md')==='Bob’s new note\n'&&await text(c)==='Carol version\n');
 await a.changePermissions({readOnly:[]});await b.changePermissions({memberPins:true});
 connect(a,b);connect(a,c);await until(()=>[a,b,c].every(s=>s.permissions.conflicted));
 const api=service(a),state=await api.recoveryCapture(a.id);
 await until(()=>[...(a.recoveryCopies?.values()||[])].some(r=>r.device===b.device.publicKey.toString('hex'))&&[...(a.recoveryCopies?.values()||[])].some(r=>r.device===c.device.publicKey.toString('hex')),15000);
 const choices=await api.recoveryState(a.id);assert.equal(choices.copies.length,3);
 const bob=choices.copies.find(r=>r.device===b.device.publicKey.toString('hex'));
 assert.match(bob.name,/Bob/);
 const record=[...a.recoveryCopies.values()].find(r=>r.device===bob.device);
 assert.throws(()=>copies.verify(a,{...record,alias:'Forged'}),/signature/);
 assert.throws(()=>copies.verify(a,{...record,vault:'0'.repeat(32)}),/Invalid/);
 assert.throws(()=>copies.verify(a,{...record,unknown:true}),/Invalid/);
 await assert.rejects(copies.request({shared:b,device:c.device.publicKey.toString('hex'),admission:{creator:false}},state.incident.id,()=>{}),/Only the creator/);
 const creator=a.permissions.roles.creator;

 const preview=await api.recoveryInspect(a.id,bob.id);
 assert.equal(preview.notes.find(n=>n.path==='Plan.md').text,'Bob version to continue\n');
 assert.equal(preview.notes.find(n=>n.path==='Extra.md').text,'Bob’s new note\n');
 // An incident reload must rediscover cached copy bytes without needing another manifest.
 a.readyCopies.clear(); await api.recoveryState(a.id);
 await until(()=>a.readyCopies.has(bob.id));

 await api.recoveryChoose(a.id,{incident:state.incident.id,copy:bob.id});
 await until(()=>[a,b,c].every(s=>s.permissions.ready&&s.continuation===1),15000);
 await until(async()=>[await a.read('Plan.md'),await b.read('Plan.md'),await c.read('Plan.md')].every(s=>s==='Bob version to continue\n'));
 assert.equal(a.permissions.roles.creator,creator);
 assert.equal(await c.read('Extra.md'),'Bob’s new note\n');assert.equal(a.id,b.id);assert.equal(b.id,c.id);
 const savedCopies=await fs.readdir(path.join(a.dataDir,a.id,'recovery',state.incident.id,'copies'));assert.equal(savedCopies.length,3,'all candidate manifests remain archived');
 await c.write('Plan.md','The group continued together\n');await until(async()=>await a.read('Plan.md')==='The group continued together\n'&&await b.read('Plan.md')==='The group continued together\n');
 await a.close();r.members.splice(r.members.indexOf(a),1);
 const restarted=new SharedVault({...a,previous:[],sweepMs:700});r.members.push(restarted);await restarted.open();
 assert.equal(restarted.permissions.heads.size,1);assert.equal(restarted.continuation,1);assert.equal(await text(restarted),'The group continued together\n','the authorized new baseline and later edits survive restart');
});
