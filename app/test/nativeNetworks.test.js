'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {PeerHost}=require('../mobile/peer/host');
test('mobile Networks keep membership independent and copy submissions only on request', async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'native-networks-'));const host=await new PeerHost({directory:dir,master:Buffer.alloc(32,17),network:{bootstrap:[],host:'127.0.0.1'}}).start();
 t.after(async()=>{await host.close();await fs.rm(dir,{recursive:true,force:true});});
 const workspace=await host.call('create-vault',{name:'Personal workspace',alias:'Owner'});
 await host.call('create',{vault:workspace.id,path:'Private.md',content:'# Private'});
 const {id}=await host.call('network-create',{name:'Research collective',alias:'Owner'});
 const published=await host.call('network-publish',{network:id,kind:'work',title:'Field notes',file:{path:'Field.md',base64:Buffer.from('# Shared\n\nA field note').toString('base64')}});
 const state=await host.call('network-state',{network:id});const item=state.resources.find(r=>r.title==='Field notes');assert.ok(item);
 const preview=await host.call('network-preview',{network:id,resource:item.id});assert.equal(preview.files[0].text,'# Shared\n\nA field note');
 assert.equal((await host.call('read',{vault:workspace.id,path:'Private.md'})).content,'# Private');
 const copy=await host.call('network-copy',{network:id,resource:item.id,revision:preview.revision});assert.equal(copy.files[0].path,'Field.md');
 assert.equal(Buffer.from(copy.files[0].base64,'base64').toString(),'# Shared\n\nA field note');
 await assert.rejects(host.call('network-copy',{network:id,resource:item.id,revision:-1}),/Submission changed/);
 assert.ok((await host.call('network-list')).networks.some(n=>n.id===id));
});
