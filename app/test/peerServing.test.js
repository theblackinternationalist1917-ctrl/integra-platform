'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {installPeerServing}=require('../src/main/peerServing');
async function fixture({enabled=false,fail=false}={}) {
 const app=new EventEmitter();let state={prefs:{peerServing:enabled,theme:'dark'}},menu,quits=0,windows=[{}],opened=0;
 app.quit=()=>{quits++;};
 class Tray extends EventEmitter {constructor(){super();if(fail)throw new Error('No tray');}setToolTip(){}setContextMenu(v){menu=v;}destroy(){this.destroyed=true;}}
 const ipc=new Map(),api=await installPeerServing({app,Tray,Menu:{buildFromTemplate:v=>v},nativeImage:{createFromPath:()=>({resize(){return this;},isEmpty:()=>false,setTemplateImage(){}})},BrowserWindow:{getAllWindows:()=>windows},ipcMain:{handle:(n,f)=>ipc.set(n,f)},loadState:async()=>structuredClone(state),saveState:async next=>{state=next;},show:()=>{opened++;},icon:'fixture.png'});
 return {app,api,ipc,get state(){return state;},get menu(){return menu;},get quits(){return quits;},get opened(){return opened;},closeWindows(){windows=[];}};
}
test('serving is opt-in, survives editor closure and stops on explicit disable or quit',async()=>{
 const f=await fixture();assert.equal(f.api.keepRunning(),false);await f.api.configure(true);f.closeWindows();assert.equal(f.api.keepRunning(),true);
 assert.equal(f.state.prefs.theme,'dark');assert.equal(f.state.prefs.peerServing,true);f.menu[0].click();assert.equal(f.opened,1);
 await f.api.configure(false);assert.equal(f.api.keepRunning(),false);assert.equal(f.quits,1);
 await f.api.configure(true);f.app.emit('will-quit');assert.equal(f.api.keepRunning(),false);await assert.rejects(f.api.configure(true),/unavailable/);
});
test('saved serving mode restores but never leaves an invisible process without a tray',async()=>{
 const restored=await fixture({enabled:true});assert.equal(restored.api.keepRunning(),true);restored.menu.at(-1).click();assert.equal(restored.quits,1);
 const failed=await fixture({enabled:true,fail:true});assert.equal(failed.api.keepRunning(),false);assert.equal(failed.api.status().available,false);await assert.rejects(failed.api.configure(true),/tray/);
});
