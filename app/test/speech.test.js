'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {wave,transcribe}=require('../src/main/speech');
function wav(){const b=Buffer.alloc(32044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);return b;}
test('speech only accepts bounded mono 16 kHz PCM with consistent lengths',()=>{assert.equal(wave(wav()).length,32044);for(const bad of [{length:2**30},Buffer.alloc(10),Buffer.alloc(1920046)])assert.throws(()=>wave(bad));const b=wav();b.writeUInt32LE(48000,24);assert.throws(()=>wave(b));});
test('local speech process returns text, cancellation kills it, and private audio is cleaned',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-speech-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 process.env.INTEGRA_VOICE_TEST_SECRET='fixture-only';t.after(()=>{delete process.env.INTEGRA_VOICE_TEST_SECRET;});
 const fixture=path.join(dir,'engine.cjs');await fs.writeFile(fixture,"if(process.env.INTEGRA_VOICE_TEST_SECRET)throw new Error('Credential leak');const fs=require('node:fs');const a=process.argv;const out=a[a.indexOf('-of')+1];fs.writeFileSync(out+'.txt','Voice question');");
 const output=await transcribe({binary:process.execPath,prefix:[fixture],model:'local model',bytes:wav(),directory:path.join(dir,'work')});assert.equal(output.text,'Voice question');assert.deepEqual(await fs.readdir(path.join(dir,'work')),[]);
 await fs.writeFile(fixture,'setInterval(()=>{},1000);');const abort=new AbortController();const pending=transcribe({binary:process.execPath,prefix:[fixture],model:'local',bytes:wav(),directory:path.join(dir,'work'),signal:abort.signal});setTimeout(()=>abort.abort(),100);await assert.rejects(pending,/cancelled/);assert.deepEqual(await fs.readdir(path.join(dir,'work')),[]);
});
test('microphone grant is audio-only, temporary, and released explicitly',async()=>{
 const microphone=require('../src/main/microphone'),c={isDestroyed:()=>false};assert.equal(microphone.allowed(c,{mediaTypes:['audio']}),false);
 await microphone.authorize(c,{platform:'linux',dialog:{showMessageBox:async()=>({response:1})},window:{}});assert.equal(microphone.allowed(c,{mediaTypes:['audio']}),true);assert.equal(microphone.allowed(c,{mediaTypes:['audio','video']}),false);assert.equal(microphone.allowed(c,{}),false);microphone.release(c);assert.equal(microphone.allowed(c,{mediaType:'audio'}),false);
});
