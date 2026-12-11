'use strict';
// Ephemeral, authenticated RPC. Provider credentials and private histories never enter Yjs.
const crypto=require('node:crypto');
const {assertAccess}=require('./contentAccess');
const ID=/^[0-9a-f]{32}$/;
const MAX=96*1024;
function context(shared){return {vault:shared.id,policy:shared.permissions.hash,continuation:shared.continuation||0,epoch:shared.epoch};}
function current(shared,c){assertAccess(shared);const now=context(shared);if(!c||Object.keys(now).some(k=>now[k]!==c[k]))throw new Error('The vault changed. Send your question again.');}
function usable(peer){return peer.serviceVersion===1&&peer.policy.ready&&!peer.closed;}
function hostAllowed(shared,device){if(typeof device!=='string'||!(/^[0-9a-f]{64}$/).test(device))return false;const peer=[...shared.peers].find(p=>p.device===device),credential=peer?.serviceCredential||(device===shared.device.publicKey.toString('hex')?shared.credential:null);if(!credential)return false;const admitted=shared.admit(Buffer.from(device,'hex'),credential);return Boolean(admitted&&!admitted.revoked);}
function status(shared){
 assertAccess(shared);const local=shared.aiHost?.status?.();
 const peers=[...shared.peers].filter(p=>usable(p)&&p.aiOffer&&hostAllowed(shared,p.device));
 const models=[...(local?[{host:shared.device.publicKey.toString('hex'),...local}]:[]),...peers.map(p=>({host:p.device,...p.aiOffer}))].sort((a,b)=>a.host.localeCompare(b.host)),offer=models[0];
 return {available:Boolean(offer),models,...(offer?{name:offer.name,provider:offer.provider}:{}),context:context(shared)};
}
function announce(shared){for(const peer of shared.peers)if(usable(peer))peer.sendService('offer',{offer:shared.aiHost?.status?.()||null});}
function validate(input){
 if(!input||typeof input!=='object'||typeof input.message!=='string'||!input.message.trim()||input.message.length>12000)throw new Error('Enter a shorter question.');
 if(input.note!==undefined&&(typeof input.note!=='string'||input.note.length>24000))throw new Error('Choose a shorter note excerpt.');
 const history=input.history||[];
 if(!Array.isArray(history)||history.length>12||history.some(m=>!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>12000)||Buffer.byteLength(JSON.stringify(input))>MAX)throw new Error('Start a new AI chat.');
 return {message:input.message.trim(),note:input.note||'',history:history.map(m=>({role:m.role,content:m.content}))};
}
async function request(shared,op,input={},expected=context(shared),{timeout=90000,signal}={}){
 current(shared,expected);
 const state=status(shared),target=input.host||state.models[0]?.host,offer=state.models.find(m=>m.host===target);if(input.modelRevision&&offer?.revision!==input.modelRevision)throw new Error('This model changed. Choose it again.');
 if(target===shared.device.publicKey.toString('hex')&&shared.aiHost?.status?.())return shared.aiHost.run(op,input,{device:target,credential:shared.credential,context:expected,signal,guard:()=>{current(shared,expected);if(signal?.aborted||!shared.aiHost?.status?.()||shared.aiHost.status().revision!==offer?.revision)throw new Error('This model changed. Choose it again.');}});
 const peer=[...shared.peers].find(p=>usable(p)&&p.aiOffer&&hostAllowed(shared,p.device)&&p.device===target);
 if(!peer)throw new Error('Vault AI is offline. Ask a host to open Integra.');
 shared.aiPending ||= new Map();if(shared.aiPending.size>=8)throw new Error('Wait for the current request.');
 const id=crypto.randomBytes(16).toString('hex');
 return new Promise((resolve,reject)=>{
  const finish=(error,result)=>{const slot=shared.aiPending.get(id);if(!slot)return;shared.aiPending.delete(id);clearTimeout(timer);signal?.removeEventListener('abort',cancel);error?reject(error):resolve(result);};
  const cancel=()=>{peer.sendService('cancel',{id,context:expected});finish(new Error('Request cancelled.'));};
  const timer=setTimeout(()=>{peer.sendService('cancel',{id,context:expected});finish(new Error('Vault AI took too long. Try again.'));},timeout);timer.unref?.();
  shared.aiPending.set(id,{peer,context:expected,finish});signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted){cancel();return;}peer.sendService('request',{id,op,input,context:expected,revision:offer?.revision});
 });
}
const OPS=new Set(['ask','tasks','task-add','task-remove']);
function receive(peer,header,payload){
 if(!usable(peer)||header.policy!==peer.shared.permissions.hash)return;
 if(payload.length>MAX)throw new Error('Vault service message is too large.');
 let message;try{message=JSON.parse(payload.toString());}catch{throw new Error('Invalid vault service message.');}
 const shared=peer.shared;
 if(header.op==='offer'){
  const offer=message.offer;
  if(offer!==null&&(!hostAllowed(shared,peer.device)||!offer||typeof offer.name!=='string'||offer.name.length>120||typeof offer.provider!=='string'||offer.provider.length>160||(offer.revision!==undefined&&!/^[a-f0-9]{64}$/.test(offer.revision))))throw new Error('Invalid vault AI host.');
  peer.aiOffer=offer;shared.emit('ai');return;
 }
 if(!ID.test(message.id))throw new Error('Invalid vault request.');
 if(header.op==='result'){
  const slot=shared.aiPending?.get(message.id);if(!slot||slot.peer!==peer)return;
  try{current(shared,slot.context);if(!hostAllowed(shared,peer.device))throw new Error('Vault AI host changed.');slot.finish(message.error?new Error(String(message.error).slice(0,200)):null,message.result);}catch(error){slot.finish(error);}return;
 }
 peer.aiRunning ||= new Map();
 if(header.op==='cancel'){peer.aiRunning.get(message.id)?.abort();return;}
 if(header.op!=='request'||!OPS.has(message.op))throw new Error('Unknown vault service request.');
 const respond=(error,result)=>{if(usable(peer))peer.sendService('result',{id:message.id,...(error?{error}:{result})});};
 try{
  current(shared,message.context);
  if(!shared.aiHost?.status?.())throw new Error('Vault AI is offline.');if(message.revision!==shared.aiHost.status().revision)throw new Error('This model changed. Choose it again.');
  const admitted=shared.admit(peer.remoteKey,peer.serviceCredential);if(!admitted||admitted.revoked)throw new Error('Vault access ended.');
  if(peer.aiRunning.size>=1)throw new Error('Wait for your current request.');
  if(message.op==='ask')validate(message.input);
  const now=Date.now();shared.aiRates ||= new Map();const recent=(shared.aiRates.get(peer.device)||[]).filter(t=>now-t<60000);if(recent.length>=8)throw new Error('Wait a moment before asking again.');recent.push(now);shared.aiRates.set(peer.device,recent);
  const abort=new AbortController();peer.aiRunning.set(message.id,abort);
  const guard=()=>{current(shared,message.context);if(!usable(peer)||abort.signal.aborted||!shared.aiHost?.status?.()||message.revision!==shared.aiHost.status().revision||!shared.admit(peer.remoteKey,peer.serviceCredential)||shared.admit(peer.remoteKey,peer.serviceCredential).revoked)throw new Error('Vault AI connection changed.');};
  Promise.resolve().then(()=>shared.aiHost.run(message.op,message.input,{device:peer.device,credential:peer.serviceCredential,context:message.context,signal:abort.signal,guard})).then(result=>{guard();respond(null,result);}).catch(()=>respond('Vault AI could not finish. Try again.')).finally(()=>peer.aiRunning.delete(message.id));
 }catch(error){respond(String(error.message).slice(0,200));}
}
function disconnect(peer){for(const slot of peer.shared.aiPending?.values()||[])if(slot.peer===peer)slot.finish(new Error('Vault AI disconnected. Try again.'));for(const abort of peer.aiRunning?.values()||[])abort.abort();peer.aiRunning?.clear();peer.aiOffer=null;}
function wire(shared){if(shared.aiWired)return;shared.aiWired=true;shared.on('permission',()=>{for(const peer of shared.peers){disconnect(peer);}announce(shared);});}
module.exports={context,current,status,request,receive,announce,disconnect,wire,validate};
