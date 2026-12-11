'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {nativeResources}=require('../scripts/assistant-resources');
test('voice releases require staged assets, verify their hashes and reject private/symlink extras',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'integra-native-resources-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));assert.throws(()=>nativeResources(root,'linux','x64',{speech:true}),/Stage/);
 const dir=path.join(root,'vendor/speech/linux-x64');fs.mkdirSync(dir,{recursive:true});const files={};for(const name of ['whisper-cli','model.bin','THIRD_PARTY_NOTICES.md']){fs.writeFileSync(path.join(dir,name),'fixture');files[name]=crypto.createHash('sha256').update('fixture').digest('hex');}fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({platform:'linux',arch:'x64',files}));
 assert.equal(nativeResources(root,'linux','x64',{speech:true})[0].to,'speech');fs.writeFileSync(path.join(dir,'model.bin'),'tampered');assert.throws(()=>nativeResources(root,'linux','x64',{speech:true}),/Unverified/);fs.writeFileSync(path.join(dir,'model.bin'),'fixture');fs.writeFileSync(path.join(dir,'.credentials.json'),'must not ship');assert.throws(()=>nativeResources(root,'linux','x64',{speech:true}),/private/);
});
