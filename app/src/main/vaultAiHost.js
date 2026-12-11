'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const rpc=require('./collab/vaultAi');
const {readPrivateJson,writePrivateJson,serialQueue}=require('./collab/privateFile');
const {assistantSettings}=require('./securityPolicy');
const {createCredentialStore}=require('./localCredentials');
const {osCredentialProtection}=require('./credentialProtection');
const {EngineClient}=require('./engineClient');
const fingerprint=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function install({app,ipcMain,dialog,getWindow,loadState,service,vault,ready,localModels,kernel=null,subscriptions={},protection=osCredentialProtection()}){
 const file=path.join(app.getPath('userData'),'vault-ai-hosts.json'),saved=await readPrivateJson(file,'vault AI hosts'),changes=serialQueue(),active=new Map(),requests=new Map(),models=new Map();
 const credentials=createCredentialStore(path.join(app.getPath('userData'),'credentials.json'),protection);
 saved.hosts ||= {};saved.jobs ||= {};let closed=false,rate=[];
 async function refresh(){try{
  const state=await loadState(),settings=assistantSettings(state.prefs?.assistant||{},{stored:true}),subscription=subscriptions[settings.provider];
  const account=subscription?await subscription.sharedStatus():null;
  const available=subscription?account.connected:settings.provider==='local'?Boolean(localModels?.pathOf(settings.model)):Boolean((await credentials.status([settings.key_env||'OPENCODE_GO_API_KEY']))[settings.key_env||'OPENCODE_GO_API_KEY']);
  for(const {shared}of service.open.values()){
   const previous=models.get(shared.id);
   if(saved.hosts[shared.id]?.disabled||!available)models.delete(shared.id);
   else{const provider=subscription?(settings.provider==='claude-plan'?'Claude plan':'ChatGPT plan'):settings.provider==='local'?'Local model':new URL(settings.base_url||require('./localCredentials').DEFAULT_PROVIDER).host;
    const next={settings,name:settings.model||'Vault AI',provider,fingerprint:fingerprint([settings,account?.revision])};if(previous?.fingerprint!==next.fingerprint)models.set(shared.id,next);}
   if(previous!==models.get(shared.id))rpc.announce(shared);
  }
 }catch{for(const {shared}of service.open.values()){models.delete(shared.id);rpc.announce(shared);}}}

 const persist=()=>writePrivateJson(file,saved,2*1024*1024);
 const find=async id=>{id ||= vault.isOpen?await service.forRoot(vault.root):null;const shared=id&&service.live(id);if(!shared)throw new Error('Open a shared vault first.');rpc.current(shared,rpc.context(shared));return shared;};
 function wire(){for(const {shared}of service.open.values()){
  if(active.has(shared))continue;active.set(shared,true);rpc.wire(shared);
  shared.aiHost={status:()=>{
   const state=models.get(shared.id);if(closed||!state||!shared.permissions.ready||shared.permissions.busy||shared.disabled)return null;
   return {name:state.name,provider:state.provider,revision:state.fingerprint};
  },run:(op,input,ctx)=>run(shared,op,input,ctx)};rpc.announce(shared);
 }}
 async function answer(shared,input,ctx){
  rpc.validate(input);ctx.guard();const approved=models.get(shared.id);if(!approved)throw new Error('Vault AI is offline.');
  let settings={...approved.settings,max_output_tokens:Math.min(approved.settings.max_output_tokens||2048,2048),timeout:60};
  if(settings.provider==='local'){const model=localModels?.pathOf(settings.model);if(!model)throw new Error('Download the shared AI model on this host.');settings.local_model_path=model;}
  const all=await credentials.environment(settings);ctx.guard();
  const key=settings.key_env||'OPENCODE_GO_API_KEY',bindings=JSON.parse(all.INTEGRA_CREDENTIAL_BINDINGS||'{}');
  const env={INTEGRA_CREDENTIAL_BINDINGS:JSON.stringify(bindings[key]?{[key]:bindings[key]}:{}),...(all[key]?{[key]:all[key]}:{})};
  const state=await loadState();ctx.guard();
  const READ_ONLY_PEER=new Set(['kernel.ws_browse','kernel.ws_search','kernel.ws_read','kernel.studio_emit']);
  let peerLease=null;let peerCalls=null;
  if(kernel?.capGate&&ctx.device){
   const areas=['general'];
   try{
    const gate=require('./collab/areaAccess').gateFor(shared);
    for(const a of shared.permissions?.areas||[])if(gate.canRead(ctx.device,`${a.folder}/_`))areas.push(a.folder);
   }catch{}
   peerLease=kernel.capGate.mintLease({actor:'peer-agent',requesterPubkey:ctx.device,scopeId:shared.id,userReadScopes:[`subnet://${shared.id}`,`global://${shared.id}`,'solo://'],aclReadableAreas:areas,allowSealedAreas:false});
   peerCalls=kernel.hostCalls({});
  }
  const client=new EngineClient(require('./engineCommand').resolveEngineCommand(state.prefs,{app}),{env,timeout:85000,onHost:async message=>{
   ctx.guard();
   if(peerCalls&&peerLease&&READ_ONLY_PEER.has(message.name)){
    return peerCalls[message.name]({...(message.arguments||{}),lease_id:peerLease.leaseId});
   }
   const expected=settings.provider==='claude-plan'?'subscription.claudeComplete':'subscription.complete',subscription=subscriptions[settings.provider];
   if(!subscription||message.name!==expected)throw new Error('Vault AI cannot run application actions.');
   return subscription.completeShared(message.arguments,()=>{ctx.guard();if(ctx.signal?.aborted||models.get(shared.id)!==approved)throw new Error('Request cancelled.');},{id:shared.id,name:shared.name||path.basename(shared.root)});
  }});
  const cancel=()=>client.close({silent:true});ctx.signal?.addEventListener('abort',cancel,{once:true});
  try{if(ctx.signal?.aborted)throw new Error('Request cancelled.');await client.hello();ctx.guard();const reqPayload={settings,...rpc.validate(input),...(peerLease?{use_kernel_read_tools:true,lease_id:peerLease.leaseId}:{})};const result=await client.request('shared.complete',reqPayload);ctx.guard();if(models.get(shared.id)!==approved)throw new Error('Vault AI changed.');return {text:String(result.text||'').slice(0,24000),proposals:[]};}
  finally{if(peerLease)kernel.capGate.revokeLease(peerLease.leaseId);ctx.signal?.removeEventListener('abort',cancel);cancel();}
 }
 async function run(shared,op,input,ctx){
  ctx.guard();const key=shared.id+':'+ctx.device;
  if(op==='tasks')return Object.values(saved.jobs).filter(j=>j.vault===shared.id&&j.device===ctx.device).map(({credential,context,model,...j})=>j);
  if(op==='task-add')return changes(async()=>{
   ctx.guard();if(typeof input.id!=='string'||!/^[0-9a-f-]{36}$/.test(input.id)||typeof input.text!=='string'||!input.text.trim()||input.text.length>4000||!Number.isSafeInteger(input.at)||input.at<=Date.now()||input.at>Date.now()+366*86400000)throw new Error('Enter a short task and a future time.');
   if(Object.values(saved.jobs).filter(j=>j.vault===shared.id&&j.device===ctx.device).length>=24)throw new Error('Remove a task before adding another.');
   const old=saved.jobs[input.id];if(old){if(old.device!==ctx.device||old.vault!==shared.id||old.text!==input.text||old.at!==input.at)throw new Error('This task changed.');return {id:old.id};}
   const job={id:input.id,vault:shared.id,device:ctx.device,credential:ctx.credential||shared.credential,context:ctx.context,model:models.get(shared.id)?.fingerprint,text:input.text.trim(),at:input.at,state:'scheduled'};const next={...saved,jobs:{...saved.jobs,[input.id]:job}};await writePrivateJson(file,next,2*1024*1024);saved.jobs=next.jobs;ctx.guard();return {id:input.id};
  });
  if(op==='task-remove')return changes(async()=>{ctx.guard();const job=saved.jobs[input.id];if(!job||job.device!==ctx.device||job.vault!==shared.id)throw new Error('This task is unavailable.');const jobs={...saved.jobs};delete jobs[input.id];await writePrivateJson(file,{...saved,jobs},2*1024*1024);saved.jobs=jobs;return {ok:true};});
  if(op!=='ask')throw new Error('Unknown vault AI action.');rate=rate.filter(at=>Date.now()-at<60000);if(rate.length>=12)throw new Error('This model is busy. Try again shortly.');rate.push(Date.now());
  if(requests.has(key)||requests.size>=2)throw new Error('Vault AI is busy. Try again shortly.');
  const abort=new AbortController(),cancel=()=>abort.abort();ctx.signal?.addEventListener('abort',cancel,{once:true});requests.set(key,abort);
  try{if(ctx.signal?.aborted)abort.abort();return await answer(shared,input,{...ctx,signal:abort.signal});}
  finally{requests.delete(key);ctx.signal?.removeEventListener('abort',cancel);}
 }
 async function tick(){for(const job of Object.values(saved.jobs)){
  if(job.state!=='scheduled'||job.at>Date.now()||!models.has(job.vault)||requests.size>=2||requests.has(job.vault+':'+job.device))continue;
  const shared=service.live(job.vault);if(!shared||!shared.aiHost?.status?.())continue;
  const guard=()=>{rpc.current(shared,job.context);const member=shared.admit(Buffer.from(job.device,'hex'),job.credential);if(!member||member.revoked||saved.jobs[job.id]!==job||job.model!==models.get(job.vault)?.fingerprint)throw new Error('Task access changed.');};
  try{guard();await changes(async()=>{guard();job.state='running';await persist();});const result=await run(shared,'ask',{message:job.text},{device:job.device,context:job.context,credential:job.credential,guard});guard();job.result=result.text;job.state='done';}
  catch{job.state='needs-review';}
  await changes(persist);
 }}
 service.on('changed',()=>{wire();refresh();});await ready;wire();await refresh();for(const job of Object.values(saved.jobs))if(job.state==='running')job.state='needs-review';
 const timer=setInterval(()=>refresh().then(tick).catch(()=>{}),20000);timer.unref?.();
 ipcMain.handle('vault-ai:status',async(_e,id)=>{const shared=await find(id);return {...rpc.status(shared),id:shared.id,hosting:!saved.hosts[shared.id]?.disabled,canHost:true};});
 ipcMain.handle('vault-ai:configure',async(_e,id,on)=>changes(async()=>{
  if(typeof on!=='boolean')throw new Error('Choose a vault AI setting.');const shared=await find(id);
  saved.hosts[shared.id]={disabled:!on};if(!on)for(const [key,abort]of requests)if(key.startsWith(shared.id+':'))abort.abort();
  await persist();await refresh();rpc.announce(shared);return rpc.status(shared);
 }));
 ipcMain.handle('vault-ai:request',async(_e,id,op,input,expected)=>{const shared=await find(id);return rpc.request(shared,op,input,expected);});
 app.on('will-quit',()=>{closed=true;clearInterval(timer);for(const abort of requests.values())abort.abort();});
 return {wire};
}
module.exports={install};
