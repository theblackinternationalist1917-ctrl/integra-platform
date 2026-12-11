'use strict';
// The collaboration service already owns all registered replicas independently of the editor.
// Keep its process reachable after closing windows: on by itself once a shared vault exists (autoServe.js),
// and the person can turn it off.
const {serialQueue}=require('./collab/privateFile');
async function installPeerServing({app,Tray,Menu,nativeImage,BrowserWindow,ipcMain,loadState,saveState,show,icon,collab,Notification}) {
 let enabled=(await loadState()).prefs?.peerServing===true,tray=null,closed=false;
 const change=serialQueue();
 const status=()=>({enabled,available:Boolean(tray),detail:'Syncs while this computer is awake and online.'});
 function menu(){if(!tray)return;tray.setToolTip(enabled?'Integra · background sync on':'Integra');tray.setContextMenu(Menu.buildFromTemplate([
  {label:'Open Integra',click:show},
  {label:'Keep syncing when windows close',type:'checkbox',checked:enabled,click:item=>configure(item.checked).catch(()=>menu())},
  {label:'While this computer is awake and online',enabled:false},
  {type:'separator'},{label:'Quit Integra',click:()=>app.quit()},
 ]));}
 function configure(value){return change(async()=>{
  if(typeof value!=='boolean'||closed)throw new Error('Background sync is unavailable.');
  if(value&&!tray)throw new Error('The system tray is unavailable. Keep an Integra window open to sync.');
  const state=await loadState();state.prefs={...state.prefs,peerServing:value};await saveState(state);enabled=value;menu();
  if(!enabled&&!BrowserWindow.getAllWindows().length)app.quit();return status();
 });}
 try{const image=nativeImage.createFromPath(icon).resize({width:18,height:18});if(image.isEmpty())throw new Error('Missing tray icon');
  if(process.platform==='darwin')image.setTemplateImage(true);tray=new Tray(image);tray.on('double-click',show);menu();
 }catch{tray?.destroy();tray=null;enabled=false;}
 ipcMain.handle('serving:status',status);ipcMain.handle('serving:configure',(_event,value)=>configure(value));
 app.on('will-quit',()=>{closed=true;tray?.destroy();tray=null;});
 if(collab)require('./autoServe').install({app,collab,serving:{status,configure},loadState,notify:body=>{try{new Notification({title:'Integra',body}).show();}catch{}}});
 return {status,configure,keepRunning:()=>enabled&&Boolean(tray)&&!closed};
}
module.exports={installPeerServing};
