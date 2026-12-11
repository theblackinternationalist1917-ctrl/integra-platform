'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const MARKER='# Managed by Integra background sync.';
// Desktop entries unescape backslashes before Exec parses its quoted arguments.
const quote=value=>('"'+value.replace(/[\\"`$]/g,c=>'\\'+c)+'"').replace(/\\/g,'\\\\').replace(/%/g,'%%');
async function configureAtLogin(app,on,{platform=process.platform,executable=process.env.APPIMAGE||process.execPath,environment=process.env,home=require('node:os').homedir(),lite=require('../../package.json').name==='integra-lite'}={}){
 if(typeof on!=='boolean')throw new Error('Choose a startup setting.');
 if(!app.isPackaged)throw new Error('Install Integra before enabling startup.');
 if(platform!=='linux'){app.setLoginItemSettings({openAtLogin:on,openAsHidden:true,...(platform==='win32'?{args:['--background']}:{})});return;}
 if(/[=\r\n\0]/.test(executable))throw new Error('The application path cannot be used at login.');
 const flatpak=environment.FLATPAK_ID,appid=lite?'com.integra.lite':'com.integra.gui';
 if(flatpak&&flatpak!==appid)throw new Error('Enable startup from your desktop settings.');
 const config=flatpak?(environment.HOST_XDG_CONFIG_HOME||path.join(home,'.config')):app.getPath('appData');
 if(!path.isAbsolute(config))throw new Error('Startup settings are unavailable.');
 const command=flatpak?`/usr/bin/flatpak run ${appid} --background`:`${quote(executable)} --background`;
 const file=path.join(config,'autostart',lite?'integra-lite-peer.desktop':'integra-peer.desktop');
 const previous=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
 if(previous&&(!previous.isFile()||previous.nlink!==1||!(await fs.readFile(file,'utf8')).startsWith(MARKER)))throw new Error('A custom startup entry already exists. Update it in your desktop settings.');
 if(on)await require('./jsonFile').writeDurable(file,`${MARKER}\n[Desktop Entry]\nType=Application\nName=${lite?'Integra Lite':'Integra'} background sync\nExec=${command}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`);
 else if(previous)await fs.unlink(file);
}
function startHidden(app,serving,argv=process.argv){
 if(!serving?.keepRunning())return false;
 let login={};try{login=app.getLoginItemSettings?.()||{};}catch{}
 return argv.includes('--background')||login.wasOpenedAtLogin===true||login.wasOpenedAsHidden===true;
}
module.exports={configureAtLogin,startHidden};
