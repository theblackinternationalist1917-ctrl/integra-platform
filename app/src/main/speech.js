'use strict';
const {makePrivate}=require('./privateAcl');
const fs=require('node:fs/promises'), path=require('node:path'), {spawn}=require('node:child_process');
function wave(input) {
 if(!(input instanceof Uint8Array)&&!Array.isArray(input))throw new Error('Invalid speech recording');
 if(input.length>1920044)throw new Error('Record up to one minute of speech.');
 const b=Buffer.from(input);
 if(b.length<46||b.length>1920044||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'
  ||b.toString('ascii',12,16)!=='fmt '||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1
  ||b.readUInt32LE(24)!==16000||b.readUInt32LE(28)!==32000||b.readUInt16LE(32)!==2||b.readUInt16LE(34)!==16
  ||b.toString('ascii',36,40)!=='data'||b.readUInt32LE(40)!==b.length-44||b.readUInt32LE(4)!==b.length-8||b.length%2)throw new Error('Record up to one minute of speech.');
 return b;
}
async function transcribe({binary,model,bytes,directory,signal,prefix=[],run=spawn}) {
 await fs.mkdir(directory,{recursive:true,mode:0o700});
 const dir=await fs.mkdtemp(path.join(directory,'speech-')),file=path.join(dir,'input.wav'),out=path.join(dir,'result');
 try {
  await makePrivate(dir);await fs.writeFile(file,wave(bytes),{mode:0o600});await makePrivate(file);await fs.writeFile(out+'.txt','',{mode:0o600});await makePrivate(out+'.txt');
  if(signal?.aborted)throw new Error('Transcription cancelled');
  await new Promise((resolve,reject)=>{
   const child=run(binary,[...prefix,'-m',model,'-f',file,'-otxt','-of',out,'-nt'],{stdio:['ignore','ignore','pipe'],windowsHide:true,env:{PATH:process.env.PATH||'',HOME:require('node:os').homedir(),TMPDIR:require('node:os').tmpdir(),...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'}});
   let finished=false,timedOut=false;
   const abort=()=>{child.kill('SIGKILL');};
   const timer=setTimeout(()=>{timedOut=true;abort();},90000);
   signal?.addEventListener('abort',abort,{once:true});
   const done=e=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);e?reject(e):resolve();};
   child.stderr?.on('data',()=>{});
   child.on('error',()=>done(new Error('Could not start the local speech engine. Configure it again.')));
   child.on('close',code=>done(signal?.aborted?new Error('Transcription cancelled'):timedOut?new Error('Transcription took too long. Try a shorter recording.'):code!==0?new Error('Could not transcribe this recording.'):null));
  });
  const stat=await fs.stat(out+'.txt');if(stat.size>64000)throw new Error('The transcript is too long.');
  const text=(await fs.readFile(out+'.txt','utf8')).trim();
  if(!text)throw new Error('No speech detected. Try again.');return {text};
 } finally {await fs.rm(dir,{recursive:true,force:true});}
}
module.exports={wave,transcribe};
