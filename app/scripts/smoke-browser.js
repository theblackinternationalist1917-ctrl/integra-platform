'use strict';
// Real native WebContentsView, PDF conversion and downloads; disposable local pages/vault only.
const {app,BrowserWindow,ipcMain,dialog}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const scratch=path.join(os.tmpdir(),`integra-browser-smoke-${process.pid}`);app.setPath('userData',path.join(scratch,'profile'));
app.whenReady().then(async()=>{let win,server,vault;try{
 await fs.mkdir(scratch,{recursive:true});const root=path.join(scratch,'vault');await fs.mkdir(root);
 vault=new (require('../src/main/vault').Vault)();await vault.open(root);
 const preload=path.join(scratch,'preload.cjs');await fs.writeFile(preload,"const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('fixture',{go:v=>ipcRenderer.invoke('browser:go',v),show:v=>ipcRenderer.invoke('browser:show',v),action:(a,v)=>ipcRenderer.invoke('browser:action',a,v)});");
 const page=path.join(scratch,'index.html');await fs.writeFile(page,'<!doctype html><title>Native browser fixture</title>');
 win=new BrowserWindow({width:900,height:700,show:false,webPreferences:{preload,sandbox:true,contextIsolation:true,nodeIntegration:false}});await win.loadFile(page);
 require('../src/main/browser').registerBrowser(()=>win,vault);
 server=http.createServer((request,response)=>{if(request.url==='/file.txt'){response.writeHead(200,{'Content-Disposition':'attachment; filename=file.txt','Content-Type':'text/plain'});response.end('Explicit local download');return;}
  response.writeHead(200,{'Content-Type':'text/html'});response.end('<!doctype html><title>Local browser page</title><nav><p>Navigation</p></nav><article><h1>Local source</h1><p>Only this disposable page is saved.</p><p hidden>Hidden text</p></article>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
 const invoke=(name,...args)=>win.webContents.executeJavaScript(`fixture.${name}(...${JSON.stringify(args)})`);
 await invoke('go',origin);await invoke('show',{x:0,y:0,width:800,height:600});
 const view=win.contentView.children.find(v=>v.webContents);assert.ok(view?.getVisible());assert.equal(await view.webContents.executeJavaScript('typeof window.integra'),'undefined');
 assert.deepEqual(await invoke('action','reading',origin+'/'),[{tag:'h1',text:'Local source'},{tag:'p',text:'Only this disposable page is saved.'}]);
 await assert.rejects(invoke('action','reading',origin+'/another-page'),/Open a web page/);
 await assert.rejects(invoke('go','file:///etc/passwd'),/HTTP/);
 const original=dialog.showOpenDialog;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[root]});
 try{
  const markdown=await invoke('action','markdown',{});assert.match(await fs.readFile(path.join(root,markdown),'utf8'),/Local source/);
  const pdf=await invoke('action','pdf',{});assert.equal((await fs.readFile(path.join(root,pdf))).subarray(0,4).toString(),'%PDF');
  const download=await invoke('action','download',{url:origin+'/file.txt'});assert.equal(await fs.readFile(path.join(root,download),'utf8'),'Explicit local download');
  vault.readPermission=()=>({blocked:true,reason:'Reconnect first'});await assert.rejects(invoke('show',{x:0,y:0,width:800,height:600}),/Reconnect/);assert.equal(view.getVisible(),false);
  await assert.rejects(invoke('action','markdown',{}),/Reconnect/);
  await assert.rejects(invoke('action','reading',origin+'/'),/Reconnect/);
 }finally{dialog.showOpenDialog=original;}
 console.log('Native browser passed: isolated web page, Markdown, PDF, explicit download and recovery gating.');
 await vault.close();win.destroy();await new Promise(resolve=>server.close(resolve));await fs.rm(scratch,{recursive:true,force:true});app.exit(0);
 }catch(e){console.error(e.stack||e);try{await vault?.close();win?.destroy();server?.close();}catch{}app.exit(1);}
});
