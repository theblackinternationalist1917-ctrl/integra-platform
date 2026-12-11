'use strict';
// Read the existing host-bound DeepSeek credential through Integra's OS protection.
// The selected value enters only the live-test child environment, never logs or files.
const path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const GUI=path.resolve(__dirname,'../../Integra GUI');
const {app}=require('electron');
const {createCredentialStore}=require(path.join(GUI,'src/main/localCredentials'));
const {osCredentialProtection}=require(path.join(GUI,'src/main/credentialProtection'));
app.setName('Integra');
(async()=>{
  await app.whenReady();
  const protection=osCredentialProtection();
  protection.decrypt=async value=>require('electron').safeStorage.decryptString(Buffer.from(value,'base64'));
  const store=createCredentialStore(path.join(os.homedir(),'Library/Application Support/Integra/credentials.json'),protection);
  const env=await store.environment({key_env:'DEEPSEEK_API_KEY',base_url:'https://api.deepseek.com/v1'});
  if(!env.DEEPSEEK_API_KEY)throw new Error('The saved DeepSeek credential is unavailable');
  const child=spawn('node',[path.join(__dirname,'gui_openui_deepseek.js')],{cwd:path.resolve(__dirname,'..'),env:{...process.env,DEEPSEEK_API_KEY:env.DEEPSEEK_API_KEY},stdio:'inherit'});
  child.on('error',e=>{console.error(e.message);app.exit(1);});child.on('exit',code=>app.exit(code||0));
})().catch(e=>{console.error(e.message);app.exit(1);});
