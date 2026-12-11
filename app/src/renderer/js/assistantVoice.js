import {voiceRecorder,clipData,voicePlayer} from './voiceRecorder.js';
import {voiceDraft} from './voiceDrafts.js';
export async function speechWave(blob) {
 const ctx=new AudioContext();let buffer;try{buffer=await ctx.decodeAudioData(await blob.arrayBuffer());}finally{await ctx.close();}
 const frames=Math.min(960000,Math.ceil(buffer.duration*16000)),offline=new OfflineAudioContext(1,frames,16000),source=offline.createBufferSource();source.buffer=buffer;source.connect(offline.destination);source.start();const rendered=await offline.startRendering(),samples=rendered.getChannelData(0),out=new ArrayBuffer(44+samples.length*2),v=new DataView(out);
 const str=(at,s)=>[...s].forEach((c,i)=>v.setUint8(at+i,c.charCodeAt(0)));str(0,'RIFF');v.setUint32(4,out.byteLength-8,true);str(8,'WAVE');str(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,samples.length*2,true);samples.forEach((n,i)=>v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,n))*(n<0?32768:32767)),true));return new Uint8Array(out);
}
export function assistantVoice(assistant,{api=window.integra?.voice,container=assistant.prompt.closest('.composer'),transcriptionLabel='Transcribing on this device…'}={}) {if(!api)return;
 let generation=0,busy=false,context=null,pending=null,player=null,scope='';
 const status=document.createElement('span');status.className='voice-transcription-status';status.setAttribute('role','status');
 const drafts=document.createElement('div'),cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel transcription';cancel.hidden=true;
 const stop=()=>{generation++;api.cancel().catch(()=>{});cancel.hidden=true;status.textContent='';};cancel.onclick=stop;
 const key=c=>`assistant:${c.draftScope}`;
 function draw(){player?.destroy();player=null;drafts.replaceChildren();if(!pending)return;player=voicePlayer(pending.voice);
  const retry=document.createElement('button'),discard=document.createElement('button');retry.type=discard.type='button';retry.textContent='Transcribe saved recording';discard.textContent='Discard';retry.disabled=busy;
  retry.onclick=()=>recognize(pending);discard.onclick=async()=>{await voiceDraft(key(pending.context),null);pending=null;draw();};drafts.append(player.el,retry,discard);}
 async function recognize(saved) {
  if(busy)return;const request=++generation;busy=true;cancel.hidden=false;status.textContent=transcriptionLabel;draw();
  try {const current=await api.status();if(current.draftScope!==saved.context.draftScope)throw new Error('Open the original vault to transcribe this recording.');
   const raw=atob(saved.voice.data),blob=new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:saved.voice.mime});
   const pcm=await speechWave(blob);if(request!==generation)return;const {text}=await api.transcribe(pcm,current.scope);if(request!==generation)return;
   const prompt=assistant.prompt;prompt.value+=(prompt.value.trim()?'\n':'')+text;prompt.dispatchEvent(new Event('input',{bubbles:true}));prompt.focus();await voiceDraft(key(saved.context),null);pending=null;status.textContent='Ready to edit or send.';
  }catch(e){if(request===generation)status.textContent=e.message;}finally{busy=false;if(request===generation)cancel.hidden=true;draw();}
 }
 const recorder=voiceRecorder({permission:api,label:'AI question',finishLabel:'Transcribe',onError:e=>{status.textContent=String(e.message||e);},beforeStart:async()=>{if(busy)throw new Error('Finish the current transcription first.');if(pending)throw new Error('Transcribe or discard your saved recording first.');context=await api.status();scope=context.draftScope;if(!context.configured){if(!await api.configure())throw new Error('Choose a local speech engine and model to dictate.');}},onClip:async(blob,duration,{draftOnly})=>{
  const owner={...context},saved={context:owner,voice:await clipData(blob,duration)};await voiceDraft(key(owner),saved);
  if(scope&&scope!==owner.draftScope)return;pending=saved;draw();if(draftOnly){status.textContent='Recording saved. Transcribe when you’re ready.';return;}await recognize(saved);
 }});
 const node=document.createElement('div');node.className='assistant-voice';node.append(recorder.el,status,cancel,drafts);container.append(node);
 const box=assistant.prompt.closest('.prompt-box');if(box)box.append(recorder.trigger);
 const restore=async()=>{const version=generation,c=await api.status();if(version!==generation)return;scope=c.draftScope;pending=await voiceDraft(key(c));if(version===generation)draw();};
 window.addEventListener('integra:vault-leaving',()=>{stop();recorder.stop();scope='leaving';pending=null;draw();});window.addEventListener('integra:vault-opened',()=>restore().catch(()=>{}));window.addEventListener('integra:content-blocked',()=>{stop();recorder.stop();});
 assistant.api.onEvent?.(e=>{if(e.type==='reset'){stop();recorder.stop();}});restore().catch(()=>{});
 return {stop(){stop();recorder.stop();}};
}
