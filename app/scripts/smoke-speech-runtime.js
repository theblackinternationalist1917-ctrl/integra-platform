'use strict';
// Public synthetic speech fixture only; no microphone or user audio is read.
const fs=require('node:fs/promises'),path=require('node:path');
async function main(){const root=path.resolve(__dirname,'..'),folder=path.join(root,'vendor/speech',`${process.platform}-${process.arch}`);
 const result=await require('../src/main/speech').transcribe({binary:path.join(folder,process.platform==='win32'?'whisper-cli.exe':'whisper-cli'),model:path.join(folder,'model.bin'),bytes:await fs.readFile(path.join(root,'test/fixtures/voice-question.wav')),directory:path.join(require('node:os').tmpdir(),'integra-native-speech-check')});
 if(!/summarize the notes/i.test(result.text))throw new Error('Native speech did not recognize the synthetic fixture.');console.log('Native local speech recognized the public synthetic fixture.');}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
