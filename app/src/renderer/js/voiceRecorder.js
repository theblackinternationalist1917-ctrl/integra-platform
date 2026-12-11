// Shared recording controls. No microphone is requested until the person starts recording.
const make=(tag,text,cls)=>Object.assign(document.createElement(tag),{textContent:text||'',className:cls||''});
export function voiceRecorder({permission,onClip,onError=()=>{},beforeStart=async()=>{},label='Voice note',finishLabel='Send'}) {
 const el=make('div','','voice-recorder'),mic=make('button','','voice-mic'),status=make('span','','voice-status');
 const stop=make('button',finishLabel,'voice-stop'),cancel=make('button','Cancel'),lock=make('button','Lock');
 for(const b of [mic,stop,cancel,lock])b.type='button';
 cancel.className='voice-cancel';lock.className='voice-lock';
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS('http://www.w3.org/2000/svg','path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');path.setAttribute('d','M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0V5Zm-3 6a6 6 0 0 0 12 0M12 17v4m-4 0h8');svg.append(path);mic.append(svg);
 mic.setAttribute('aria-label',`Record ${label.toLowerCase()}`);mic.title=`Record ${label.toLowerCase()} — hold or tap`;
 status.setAttribute('role','status');el.append(mic,status,stop,lock,cancel);
 let recorder=null,stream=null,timer=null,chunks=[],size=0,start=0,discard=false,draftOnly=false,stopping=false,locked=false,starting=false,version=0,destroyed=false,held=null;
 const controls=()=>{el.dataset.state=recorder?.state==='recording'?'recording':starting?'starting':'idle';const active=Boolean(recorder||starting);el.classList.toggle('is-recording',active);stop.hidden=cancel.hidden=lock.hidden=!active;lock.hidden ||= locked;status.hidden=!active;mic.setAttribute('aria-pressed',String(active));};controls();
 function release(){clearInterval(timer);timer=null;stream?.getTracks().forEach(t=>t.stop());stream=null;permission?.release?.().catch(()=>{});}
 function finish({cancelled=false,draft=false}={}){version++;discard ||=cancelled;draftOnly ||=draft;if(stopping)return;if(recorder?.state==='recording'){stopping=true;recorder.stop();}else{release();recorder=null;starting=false;controls();}}
 async function begin() {
  if(destroyed||starting||recorder)return;const generation=++version;starting=true;discard=false;draftOnly=false;stopping=false;locked=false;controls();
  window.dispatchEvent(new CustomEvent('integra:recording',{detail:el}));
  try {
   await beforeStart();if(generation!==version)return;
   if(permission?.authorize&&!await permission.authorize())return;
   if(generation!==version)return;
   const s=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
   if(generation!==version||destroyed){s.getTracks().forEach(t=>t.stop());return;}
   stream=s;
   const mime=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported(t));
   if(!mime)throw new Error('Audio recording is unavailable on this device.');
   recorder=new MediaRecorder(s,{mimeType:mime,audioBitsPerSecond:24000});chunks=[];size=0;start=performance.now();
   const current=recorder;
   current.ondataavailable=e=>{if(e.data.size){size+=e.data.size;chunks.push(e.data);if(size>256*1024)finish({cancelled:true});}};
   current.onerror=()=>{finish({cancelled:true});onError(new Error('Recording interrupted. Try again.'));};
   current.onstop=async()=>{
    const duration=Math.min(60000,Math.max(1,Math.round(performance.now()-start))),blob=new Blob(chunks,{type:mime.split(';')[0]}),save=!discard,asDraft=draftOnly;
    release();if(recorder===current)recorder=null;starting=false;controls();
    if(save&&blob.size&&blob.size<=256*1024)try{await onClip(blob,duration,{draftOnly:asDraft});}catch(e){onError(e);}
    else if(size>256*1024)onError(new Error('Recording too large. Try a shorter voice note.'));
   };
   s.getAudioTracks().forEach(t=>t.addEventListener('ended',()=>{if(recorder===current)finish({draft:true});},{once:true}));
   current.start(250);timer=setInterval(()=>{const seconds=Math.floor((performance.now()-start)/1000);status.textContent=`Recording ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;if(seconds>=60)finish({draft:true});},200);
   if(held?.released){if(held.tap){locked=true;}else finish();}controls();
  } catch(e){release();recorder=null;onError(e.name==='NotAllowedError'?new Error('Allow microphone access to record.'):e);}
  finally{starting=false;controls();}
 }
 mic.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();mic.setPointerCapture?.(e.pointerId);if(recorder){finish();return;}held={x:e.clientX,y:e.clientY,at:performance.now(),released:false};begin();});
 mic.addEventListener('pointermove',e=>{if(!held||held.released)return;if(e.clientX-held.x < -70){held.released=true;finish({cancelled:true});}else if(e.clientY-held.y < -60){locked=true;held.released=true;controls();}});
 mic.addEventListener('pointerup',()=>{if(!held||held.released)return;held.released=true;held.tap=performance.now()-held.at<250;if(held.tap){locked=true;controls();}else if(recorder&&!locked)finish();});
 mic.addEventListener('pointercancel',()=>finish({draft:true}));
 mic.addEventListener('click',e=>{if(e.detail===0){held=null;if(recorder)finish();else{locked=true;begin().then(()=>{locked=true;controls();});}}});
 stop.addEventListener('click',()=>finish());cancel.addEventListener('click',()=>finish({cancelled:true}));lock.addEventListener('click',()=>{locked=true;controls();});
 const hidden=()=>{if(document.hidden&&(recorder||starting))finish({draft:true});};
 const another=e=>{if(e.detail!==el&&(recorder||starting))finish({draft:true});};
 const blocked=()=>{if(recorder||starting)finish({draft:true});};
 document.addEventListener('visibilitychange',hidden);window.addEventListener('integra:recording',another);window.addEventListener('integra:content-blocked',blocked);
 return {el,trigger:mic,stop:()=>finish({draft:true}),setDisabled(value){mic.disabled=Boolean(value);if(value&&(recorder||starting))finish({draft:true});},destroy(){destroyed=true;finish({draft:true});document.removeEventListener('visibilitychange',hidden);window.removeEventListener('integra:recording',another);window.removeEventListener('integra:content-blocked',blocked);}};
}
export async function clipData(blob,duration) {
 const bytes=new Uint8Array(await blob.arrayBuffer());let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return {mime:blob.type.split(';')[0],duration,data:btoa(text)};
}
export { voicePlayer } from './voicePlayer.js';
