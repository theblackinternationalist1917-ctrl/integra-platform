'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
const microphone=require('./microphone'),{transcribe}=require('./speech');
const {capture,assertCurrent}=require('./vaultBoundary');
function registerVoice({ipcMain,app,dialog,getWindow,vault,systemPreferences}) {
 const work=path.join(app.getPath('userData'),'speech-work'),cleaned=fs.rm(work,{recursive:true,force:true}).then(()=>null,()=>new Error('Local speech storage is unavailable.'));
 const scope=(stable=false)=>crypto.createHash('sha256').update(String(vault.isOpen?vault.scopeKey():'none')+(stable?'':':'+vault.generation)).digest('hex');
 const config=path.join(app.getPath('userData'),'local-speech.json'),running=new Map(),phone={};
 app.on?.('before-quit',()=>{for(const abort of running.values())abort.abort();});
 const read=async()=>{try {return JSON.parse(await fs.readFile(config,'utf8'));}catch{
  const bundled=path.join(process.resourcesPath||app.getAppPath(),'speech'),native=path.join(bundled,process.platform==='win32'?'whisper-cli.exe':'whisper-cli');
  if(await fs.stat(native).then(s=>s.isFile(),()=>false))return {binary:native,model:path.join(bundled,'model.bin')};
  const binary=path.join(os.homedir(),'.local','share','integra-speech',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const snapshots=path.join(os.homedir(),'.cache','huggingface','hub','models--Systran--faster-whisper-base','snapshots');
  const revisions=await fs.readdir(snapshots).catch(()=>[]);return revisions.length?{binary,model:path.join(snapshots,revisions.sort()[0]),backend:'faster-whisper'}:{};
 }};
 const configured=async c=>Boolean(c.binary&&c.model&&await fs.stat(c.binary).then(s=>s.isFile(),()=>false)&&await fs.stat(c.model).then(s=>c.backend==='faster-whisper'?s.isDirectory():s.isFile(),()=>false));
 ipcMain.handle('voice:authorize',event=>microphone.authorize(event.sender,{dialog,window:getWindow(),systemPreferences}));
 ipcMain.handle('voice:release',event=>microphone.release(event.sender));
 ipcMain.handle('voice:status',async()=>({configured:await configured(await read()),local:true,scope:scope(),draftScope:scope(true)}));
 ipcMain.handle('voice:configure',async()=>{
  const {response}=await dialog.showMessageBox(getWindow(),{type:'question',buttons:['Cancel','Whisper CLI','Python speech runtime'],defaultId:0,cancelId:0,message:'Choose a local speech engine',detail:'Select an installed engine and model. Your recordings stay on this device.'});if(!response)return false;
  const backend=response===2?'faster-whisper':'whisper-cli';
  const bin=await dialog.showOpenDialog(getWindow(),{title:backend==='faster-whisper'?'Select Python with faster-whisper installed':'Select the local whisper-cli speech engine',properties:['openFile']});if(bin.canceled)return false;
  const model=await dialog.showOpenDialog(getWindow(),{title:backend==='faster-whisper'?'Select a local faster-whisper model folder':'Select a Whisper GGML speech model',properties:[backend==='faster-whisper'?'openDirectory':'openFile']});if(model.canceled)return false;
  const settings={backend,binary:await fs.realpath(bin.filePaths[0]),model:await fs.realpath(model.filePaths[0])};
  if(!await configured(settings))throw new Error('Choose a speech engine and model file.');
  await fs.writeFile(config,JSON.stringify(settings),{mode:0o600});return true;
 });
 ipcMain.handle('voice:cancel',event=>{running.get(event?.sender||phone)?.abort();});
 ipcMain.handle('voice:transcribe',async(event,input,expected)=>{
  const cleanupError=await cleaned;if(cleanupError)throw cleanupError;
  const sender=event?.sender||phone;
  if(expected!==scope())throw new Error('The vault changed. Your recording is saved.');
  if(running.has(sender))throw new Error('Already transcribing.');
  const owner=vault.isOpen?capture(vault):null,check=()=>{if(owner)assertCurrent(vault,owner);};
  const settings=await read();check();if(!await configured(settings))throw new Error('Choose a local speech engine and model first.');check();
  const abort=new AbortController();running.set(sender,abort);
  const closed=()=>abort.abort();sender.once?.('destroyed',closed);
  try {const out=await transcribe({...settings,prefix:settings.backend==='faster-whisper'?[path.join(__dirname,'localSpeech.py')]:[],bytes:input,directory:work,signal:abort.signal});check();if(abort.signal.aborted)throw new Error('Transcription cancelled');return out;}
  finally {running.delete(sender);sender.removeListener?.('destroyed',closed);}
 });
}
module.exports={registerVoice};
