'use strict';
// Synthetic microphone only. Optionally exercise a real local speech engine with fixture audio.
const {app,BrowserWindow,ipcMain,session}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const scratch=path.join(os.tmpdir(),`integra-voice-ui-${process.pid}`);
app.setPath('userData',scratch);app.commandLine.appendSwitch('use-fake-device-for-media-stream');app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
if(process.env.INTEGRA_SPEECH_WAV){app.commandLine.appendSwitch('use-file-for-fake-audio-capture',process.env.INTEGRA_SPEECH_WAV);app.commandLine.appendSwitch('no-sandbox');}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{let win;try{
 await fs.mkdir(scratch,{recursive:true});const base=path.resolve(__dirname,'../src/renderer'),url=rel=>pathToFileURL(path.join(base,rel)).href;
 const preload=path.join(scratch,'preload.cjs');await fs.writeFile(preload,"const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('fixture',{transcribe:bytes=>ipcRenderer.invoke('fixture:transcribe',bytes),authorize:()=>ipcRenderer.invoke('fixture:authorize'),release:()=>ipcRenderer.invoke('fixture:release')});");
 ipcMain.handle('fixture:authorize',e=>require('../src/main/microphone').authorize(e.sender,{platform:'linux',dialog:{showMessageBox:async()=>({response:1})},window:win}));
 ipcMain.handle('fixture:release',e=>require('../src/main/microphone').release(e.sender));
 ipcMain.handle('fixture:transcribe',async(_event,bytes)=>{
  require('../src/main/speech').wave(bytes);
  if(!process.env.INTEGRA_SPEECH_PYTHON)return {text:'Voice question from the fixture'};
  return require('../src/main/speech').transcribe({binary:process.env.INTEGRA_SPEECH_PYTHON,prefix:[path.resolve(__dirname,'../src/main/localSpeech.py')],model:process.env.INTEGRA_SPEECH_MODEL,bytes,directory:path.join(scratch,'speech')});
 });
 const fixture=path.join(scratch,'index.html'),script=path.join(scratch,'fixture.js');
 await fs.writeFile(fixture,`<!doctype html><html><head><link rel="stylesheet" href="${url('css/voice.css')}"></head><body><h1>Voice notes</h1><div id="chat"></div><div class="composer"><textarea id="prompt" aria-label="Question"></textarea></div><script type="module" src="fixture.js"></script></body></html>`);
 await fs.writeFile(script,`import {voiceRecorder,clipData,voicePlayer} from '${url('js/voiceRecorder.js')}';import {assistantVoice} from '${url('js/assistantVoice.js')}';
 window.errors=[];window.clips=[];window.streams=[];const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async o=>{const s=await original(o);streams.push(s);return s;};
 const permission={authorize:()=>fixture.authorize(),release:()=>fixture.release()};
 const rec=voiceRecorder({permission,onError:e=>errors.push(e.message),onClip:async(blob,duration)=>{const v=await clipData(blob,duration);clips.push(v);document.getElementById('chat').append(voicePlayer(v).el);}});document.getElementById('chat').append(rec.el);
 window.integra={voice:{...permission,status:async()=>({configured:true,scope:'fixture',draftScope:'fixture'}),cancel:async()=>{},transcribe:bytes=>fixture.transcribe(bytes)}};
 assistantVoice({prompt:document.getElementById('prompt'),api:{onEvent:()=>{}}});window.ready=true;`);
 const ses=session.fromPartition(`voice-test-${process.pid}`);require('../src/main/ipcSecurity').installPermissionSecurity(ses,BrowserWindow,{mainPage:pathToFileURL(fixture).href});
 win=new BrowserWindow({show:false,width:700,height:650,webPreferences:{preload,session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false}});
 win.webContents.on('console-message',(_e,_l,m)=>{if(/Error|error/.test(m))console.error(m);});await win.loadFile(fixture);
 for(let i=0;i<100&&!await win.webContents.executeJavaScript('Boolean(window.ready)');i++)await wait(40);
 await win.webContents.executeJavaScript("document.querySelector('#chat .voice-mic').click()");for(let i=0;i<100&&await win.webContents.executeJavaScript("document.querySelector('#chat .voice-recorder').dataset.state")!=='recording';i++)await wait(50);await wait(1200);await win.webContents.executeJavaScript("document.querySelector('#chat .voice-stop').click()");
 for(let i=0;i<100&&!await win.webContents.executeJavaScript('clips.length');i++)await wait(40);
 const clip=await win.webContents.executeJavaScript('clips[0]');require('../src/main/collab/voice').requireVoice(clip);
 assert.equal(await win.webContents.executeJavaScript('streams.every(s=>s.getTracks().every(t=>t.readyState===\'ended\'))'),true);
 await win.webContents.executeJavaScript("document.querySelector('#chat .voice-mic').click()");await wait(350);await win.webContents.executeJavaScript("document.querySelector('#chat .voice-cancel').click()");await wait(200);assert.equal(await win.webContents.executeJavaScript('clips.length'),1);
 await win.webContents.executeJavaScript("document.querySelector('.assistant-voice .voice-mic').click()");for(let i=0;i<100&&await win.webContents.executeJavaScript("document.querySelector('.assistant-voice .voice-recorder').dataset.state")!=='recording';i++)await wait(50);await wait(process.env.INTEGRA_SPEECH_WAV?4800:1200);await win.webContents.executeJavaScript("document.querySelector('.assistant-voice .voice-stop').click()");
 let text='';for(let i=0;i<1200;i++){text=await win.webContents.executeJavaScript("document.getElementById('prompt').value");if(text)break;await wait(50);}assert.match(text,/summarize|Voice question/i);
 assert.equal(await win.webContents.executeJavaScript('streams.every(s=>s.getTracks().every(t=>t.readyState===\'ended\'))'),true);
 assert.deepEqual(await win.webContents.executeJavaScript('errors'),[]);
 const cache=path.resolve(__dirname,'../node_modules/.cache');await fs.mkdir(cache,{recursive:true});await fs.writeFile(path.join(cache,'voice-ui.png'),(await win.webContents.capturePage()).toPNG());
 console.log('Voice UI passed: synthetic recording, playback, cancellation, released microphones and editable AI transcription. Transcript:',text);
 }catch(e){console.error(e);process.exitCode=1;}finally{win?.destroy();await fs.rm(scratch,{recursive:true,force:true});app.exit(process.exitCode||0);}});
