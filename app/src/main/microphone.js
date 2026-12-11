'use strict';
// A short main-frame audio-only lease, issued after native consent. Camera/display stay denied.
const grants=new WeakMap(), consented=new WeakSet();
function allowed(contents,details) {
 const types=details?.mediaTypes || (details?.mediaType ? [details.mediaType] : []);
 return (grants.get(contents)||0)>Date.now() && types.length>0 && types.every(t=>t==='audio');
}
function release(contents){grants.delete(contents);}
async function authorize(contents,{dialog,window,systemPreferences,platform=process.platform}) {
 if(!consented.has(contents)) {
  const {response}=await dialog.showMessageBox(window,{type:'question',buttons:['Cancel','Allow microphone'],defaultId:0,cancelId:0,message:'Use your microphone?',detail:'Record voice notes or dictate to the AI. Recordings are sent only when you choose.'});
  if(response!==1)return false;
  consented.add(contents);
 }
 if(platform==='darwin'&&!await systemPreferences.askForMediaAccess('microphone'))throw new Error('Allow microphone access in System Settings.');
 if(contents.isDestroyed())return false;
 grants.set(contents,Date.now()+70000);return true;
}
module.exports={allowed,authorize,release};
