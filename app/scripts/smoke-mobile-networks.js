'use strict';
// The shipped phone/tablet UI against a real native peer, without opening a foreground test window.
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {PeerHost}=require('../mobile/peer/host');
const scratch=path.join(os.tmpdir(),'integra-mobile-networks-'+process.pid);app.setPath('userData',path.join(scratch,'profile'));app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{let host,win;try{
 host=await new PeerHost({directory:path.join(scratch,'peer'),master:Buffer.alloc(32,24),network:{bootstrap:[],host:'127.0.0.1'}}).start();
 const {id}=await host.call('network-create',{name:'Field research',alias:'Alice'});
 const publish=(title,file,kind='work')=>host.call('network-publish',{network:id,title,kind,file});
 await publish('Field notes',{path:'Field.md',base64:Buffer.from('# Field notes\n\n## Observations\n\nA shared account of the river and its surroundings.\n\n- Riverbank survey\n- Seasonal changes\n').toString('base64')});
 const packageFile=path.join(scratch,'Starter.integravault'),entries=[['Research/Welcome.md','# Research starter\n\nA field notebook for the whole team.'],['Research/Checklist.md','# Checklist\n\n- [ ] Visit the river\n- [ ] Record observations']];
 await require('../src/main/packages/container').writePackage(packageFile,{kind:'vault',title:'Research starter'},entries.map(([path,text])=>({path,size:Buffer.byteLength(text),sha256:crypto.createHash('sha256').update(text).digest('hex'),read:()=>Buffer.from(text)})));
 await publish('Research starter',{path:'Starter.integravault',base64:(await fs.readFile(packageFile)).toString('base64')},'vault-template');
 const preload=path.join(scratch,'preload.cjs');await fs.writeFile(preload,`const {ipcRenderer}=require('electron');window.addEventListener('error',e=>ipcRenderer.send('fixture-error',e.message));window.addEventListener('unhandledrejection',e=>ipcRenderer.send('fixture-error',String(e.reason)));window.CapacitorCustomPlatform={name:'ios'};window.Capacitor={PluginHeaders:[{name:'IntegraPeer',methods:['request','availability','background','awake'].map(name=>({name,rtype:'promise'}))}],nativePromise:(_plugin,method,input)=>ipcRenderer.invoke('native-network-fixture',method,input)};`);
 const errors=[];ipcMain.on('fixture-error',(_e,e)=>errors.push(e));ipcMain.handle('native-network-fixture',async(_e,method,input)=>method==='availability'?{available:true,background:false,backgroundChosen:true,awake:false}:method==='request'?{result:await host.call(input.method,input.params)}:{});
 win=new BrowserWindow({width:390,height:844,show:false,webPreferences:{preload,contextIsolation:false,nodeIntegration:false,sandbox:false,backgroundThrottling:false}});
 await win.loadFile(path.join(__dirname,'../mobile/www/index.html'));
 const js=s=>win.webContents.executeJavaScript(s,true),until=async s=>{const start=Date.now();while(!await js(s)){if(Date.now()-start>20000)throw new Error('Timed out: '+s+'; '+errors.join(';')+'; '+await js(`document.getElementById('toast').textContent+' '+(document.querySelector('.mobile-network-status')?.textContent||'')`));await new Promise(r=>setTimeout(r,40));}};
 const card=title=>js(`[...document.querySelectorAll('.mobile-network-card')].find(b=>b.querySelector('strong')?.textContent===${JSON.stringify(title)}).click()`);
 const shot=async name=>{await new Promise(r=>setTimeout(r,180));await fs.mkdir(path.join(__dirname,'../build'),{recursive:true});await fs.writeFile(path.join(__dirname,'../build',name),(await win.webContents.capturePage()).toPNG());};
 await until(`!!document.getElementById('networks-button').onclick && !!document.querySelector('.editor-body')`);
 await until(`!document.getElementById('launch-screen')`);
 await js(`document.getElementById('files-button').click()`);
 await until(`!document.getElementById('left-panel').inert`);
 await js(`document.querySelector('#left-tools [aria-label=Networks]').click()`);
 await until(`[...document.querySelectorAll('.mobile-network-card strong')].some(n=>n.textContent==='Research starter')`);
 assert.equal(await js(`getComputedStyle(document.querySelector('.mobile-networks > select')).appearance`),'none','network selectors have no decorative arrows');
 assert.equal(await js(`document.querySelector('.mobile-network-grid').scrollWidth<=document.querySelector('.mobile-network-grid').clientWidth+1`),true);
 assert.ok(await js(`getComputedStyle(document.querySelector('.mobile-network-card')).minHeight==='100px'`));
 await shot('networks-phone-library.png');
 const countNotes=()=>js(`new Promise(r=>{const q=indexedDB.open('integra-lite',1);q.onsuccess=()=>{const req=q.result.transaction('state').objectStore('state').get('notes');req.onsuccess=()=>r(Object.keys(req.result||{}).length)}})`);
 const before=await countNotes();await card('Research starter');await until(`document.querySelector('.mobile-network-prose')?.textContent.includes('Research starter')`);
 assert.equal(await countNotes(),before,'a preview adds nothing to personal notes');
 assert.equal(await js(`document.querySelector('.mobile-network-preview select').options.length`),2);
 await shot('networks-phone-vault-preview.png');
 await js(`[...document.querySelectorAll('.mobile-networks button')].find(b=>b.textContent==='Add to personal notes').click()`);
 await until(`[...document.querySelectorAll('.mobile-networks button')].some(b=>b.textContent==='Added')`);
 assert.equal(await countNotes(),before+2,'Add imports exactly the reviewed vault files');
 await js(`[...document.querySelectorAll('.mobile-network-preview-head button')].find(b=>b.textContent==='Library').click()`);
 await card('Field notes');await until(`document.querySelector('.mobile-network-prose')?.textContent.includes('Observations')`);
 assert.equal(await countNotes(),before+2,'opening another preview still writes nothing');
 win.setSize(1180,850);await new Promise(r=>setTimeout(r,250));
 assert.equal(await js(`document.querySelector('.mobile-networks').parentElement.id`),'main','tablet Networks occupies the center pane');
 for(const [id,edge]of [['left-panel','Right'],['right-panel','Left']]){
  assert.equal(await js(`getComputedStyle(document.getElementById('${id}')).border${edge}Color`),'rgb(48, 48, 48)');
  assert.equal(await js(`getComputedStyle(document.getElementById('${id}')).border${edge}Width`),'1px');
  assert.equal(await js(`Math.abs(document.getElementById('${id}').getBoundingClientRect().bottom-document.getElementById('app').getBoundingClientRect().bottom)<2`),true,'tablet panel border reaches the bottom');
 }

 assert.equal(await js(`!document.getElementById('left-panel').inert && !document.getElementById('right-panel').inert`),true);
 assert.equal(await js(`document.querySelector('.mobile-networks').scrollWidth<=document.querySelector('.mobile-networks').clientWidth+1`),true);
 await shot('networks-tablet-preview.png');
 assert.deepEqual(errors,[]);console.log('Mobile Networks smoke passed: phone/tablet layouts, native membership, note and vault previews, read-only browsing, explicit local import, and retained sidebars.');
 }catch(e){console.error(e.stack);process.exitCode=1;}finally{win?.destroy();await host?.close();await fs.rm(scratch,{recursive:true,force:true});app.exit(process.exitCode||0);}});
