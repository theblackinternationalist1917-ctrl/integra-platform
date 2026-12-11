import {voiceRecorder,clipData,voicePlayer} from './voiceRecorder.js';
import {voiceDraft} from './voiceDrafts.js';
export function chatVoice({api,container,getChat,onSent,onError,scopePrefix='',box=null}) {
 const drafts=document.createElement('div');drafts.className='voice-draft';container.append(drafts);
 let captured=null,pending=null,key='',generation=0,destroyed=false,sending=false,player=null,sendButton=null;
 const draftKey=c=>c?`${scopePrefix}chat:${c.vault}:${c.channel||''}`:'';
 const error=e=>{if(!destroyed)onError(e);};
 function draw(){if(destroyed)return;player?.destroy();player=null;sendButton=null;drafts.replaceChildren();if(!pending)return;
  player=voicePlayer(pending.voice);const send=document.createElement('button'),discard=document.createElement('button');sendButton=send;send.type=discard.type='button';send.textContent='Send recording';discard.textContent='Discard';send.disabled=sending||Boolean(getChat()?.blocked);send.onclick=()=>publish();discard.onclick=async()=>{await voiceDraft(key,null);pending=null;draw();};drafts.append(player.el,send,discard);
 }
 async function publish(automatic=false){if(!pending||sending)return;const clip=pending,targetKey=key,current=getChat();if(draftKey(current)!==targetKey||current.blocked)return;
  sending=true;draw();try{const state=await api.collab.voice({...clip,context:automatic?clip.context:current.voiceContext});await voiceDraft(targetKey,null);if(!destroyed&&key===targetKey){pending=null;onSent(state);}}
  catch(e){error(e);}finally{sending=false;draw();}
 }
 const recorder=voiceRecorder({permission:api.voice,onError:error,beforeStart:async()=>{const c=getChat();if(!c||c.blocked||!api.collab.voice)throw new Error('Connect to this chat first.');if(pending)throw new Error('Send or discard your saved recording first.');captured={vault:c.vault,channel:c.channel||'',context:{...c.voiceContext},id:crypto.randomUUID().replaceAll('-','')};},
  onClip:async(blob,duration,{draftOnly})=>{const context={...captured},targetKey=draftKey(context),target={...context,voice:await clipData(blob,duration)};await voiceDraft(targetKey,target);if(destroyed||key!==targetKey)return;pending=target;draw();if(!draftOnly)await publish(true);}});
 container.append(recorder.el);(box||container.querySelector('.ct-box'))?.append(recorder.trigger);
 return {stop:()=>recorder.stop(),async sync(chat){const next=draftKey(chat);if(next!==key){recorder.stop();key=next;pending=null;const request=++generation;if(key){const value=await voiceDraft(key);if(request!==generation||destroyed)return;pending=value;}draw();}
  else if(captured&&JSON.stringify(captured.context)!==JSON.stringify(chat?.voiceContext))recorder.stop();recorder.setDisabled(!chat||Boolean(chat.blocked));if(sendButton)sendButton.disabled=sending||Boolean(chat?.blocked);},destroy(){destroyed=true;generation++;recorder.destroy();player?.destroy();}};
}
