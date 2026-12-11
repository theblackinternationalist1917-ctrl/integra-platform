'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {configureAtLogin,startHidden}=require('../src/main/desktopStartup');
test('login serving starts without a window only while explicitly enabled',()=>{
 const app={getLoginItemSettings:()=>({wasOpenedAtLogin:true})};assert.equal(startHidden(app,{keepRunning:()=>true},[]),true);assert.equal(startHidden(app,{keepRunning:()=>false},['--background']),false);
 assert.equal(startHidden({}, {keepRunning:()=>true},['--background']),true);assert.equal(startHidden({}, {keepRunning:()=>true},[]),false);
});
test('Linux startup entries quote paths and preserve a custom entry',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'integra-startup-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const app={isPackaged:true,getPath:()=>directory},options={platform:'linux',executable:'/opt/Integra "notes"/integra',lite:false};
 await configureAtLogin(app,true,options);const file=path.join(directory,'autostart/integra-peer.desktop');assert.ok((await fs.readFile(file,'utf8')).includes(String.raw`Exec="/opt/Integra \\"notes\\"/integra" --background`));
 await configureAtLogin(app,false,options);await assert.rejects(fs.access(file),{code:'ENOENT'});
 await fs.writeFile(file,'[Desktop Entry]\nName=My custom entry\n');await assert.rejects(configureAtLogin(app,true,options),/custom startup/);assert.match(await fs.readFile(file,'utf8'),/My custom/);
});
test('Flatpak startup invokes the installed host launcher rather than a sandbox path',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'integra-flatpak-login-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 await configureAtLogin({isPackaged:true,getPath:()=>'/unused/sandbox'},true,{platform:'linux',environment:{FLATPAK_ID:'com.integra.gui',HOST_XDG_CONFIG_HOME:directory},lite:false});
 const entry=await fs.readFile(path.join(directory,'autostart/integra-peer.desktop'),'utf8');assert.match(entry,/Exec=\/usr\/bin\/flatpak run com.integra.gui --background/);
});
