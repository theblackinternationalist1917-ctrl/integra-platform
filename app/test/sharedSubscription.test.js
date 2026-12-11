'use strict';
const {writePrivate}=require('./privateFixture');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
for(const provider of ['chatgpt-plan','claude-plan'])test(provider+' peer requests retain sign-in on the host and require host approval',async t=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'integra-shared-plan-')),app=new EventEmitter(),handlers=new Map(),prompts=[],sent=[];
 Object.assign(app,{getPath:()=>base});t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const settings={provider,model:provider==='claude-plan'?'sonnet':'fixture-model'},protection={encrypt:async s=>Buffer.from(s).toString('base64'),decrypt:async s=>Buffer.from(s,'base64').toString()};
 const common={app,ipcMain:{handle:(n,fn)=>handlers.set(n,fn)},vault:{isOpen:true,root:'/an-unrelated-private-vault',generation:7},loadState:async()=>({prefs:{assistant:settings}}),getWindow:()=>null,dialog:{showMessageBox:async(_w,args)=>{prompts.push(args);return {response:1};}}};
 let api;
 if(provider==='chatgpt-plan'){
  await writePrivate(path.join(base,'chatgpt-plan.json'),JSON.stringify({encrypted:await protection.encrypt(JSON.stringify({clientId:'fixture',identity:{email:'private@example.invalid'},tokens:{access_token:'fixture-private-account-token',scope:'chatgpt.tokens.use.direct',expiresAt:Date.now()+3600000}}))}),{mode:0o600});
  api=require('../src/main/chatgptPlan').registerChatGPT({...common,protection,shell:{},fetcher:async(url,options)=>{sent.push({url,options});return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Private host answer'}]}]}})+'\n\n',{status:200});}});
 }else{
  const binary=path.join(base,'official-runtime-fixture');await fs.writeFile(binary,'fixture');await writePrivate(path.join(base,'claude-runtime.json'),JSON.stringify({binary,enabled:true}));
  api=require('../src/main/claudePlan').registerClaude({...common,run:async options=>{if(options.args[0]==='auth')return {loggedIn:true,authMethod:'claude.ai',email:'private@example.invalid'};sent.push(options);return {subtype:'success',structured_output:{text:'Private host answer',tool_calls:[]}};}});
 }
 const status=await api.sharedStatus();assert.equal(status.connected,true);assert.match(status.revision,/^[a-f0-9]{64}$/);assert.equal(JSON.stringify(status).includes('private@example'),false);
 const args={model:settings.model,messages:[{role:'user',content:'Only the member question'}],tools:[]},shared={id:'public-shared-vault-fixture',name:'Writing together'};
 const result=await api.completeShared(args,()=>{},shared);assert.equal(result.text,'Private host answer');assert.equal(prompts.length,1);assert.match(prompts[0].message,/Writing together/);assert.match(prompts[0].detail,/Vault members/);assert.equal(sent.length,1);
 assert.equal(JSON.stringify(sent[0]).includes('an-unrelated-private-vault'),false);
 await api.completeShared(args,()=>{},shared);assert.equal(prompts.length,1);
 await assert.rejects(api.completeShared({...args,tools:[{}]},()=>{},shared),/cannot run tools/);
 let changed=false;await assert.rejects(api.completeShared(args,()=>{if(changed)throw new Error('Vault changed');changed=true;},shared),/Vault changed/);
});
