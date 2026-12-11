'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{EventEmitter}=require('node:events');
const {room,connect,until}=require('./collabRoom'),ai=require('../src/main/collab/vaultAi');
const engine=process.env.INTEGRA_VAULT_AI_TEST_ENGINE;
test('a configured member desktop serves an isolated, tool-free engine by default',{skip:!engine&&'Set INTEGRA_VAULT_AI_TEST_ENGINE to a current source engine'},async t=>{
 const r=await room(t),a=await r.member('Alice',{'Note.md':'Shared note'}),b=await r.member('Bob',{}, {creator:false}),base=await fs.mkdtemp(path.join(os.tmpdir(),'integra-vault-ai-host-'));
 const protection={encrypt:async text=>Buffer.from(text).toString('base64'),decrypt:async text=>Buffer.from(text,'base64').toString()},calls=[];
 const server=http.createServer(async(req,res)=>{let text='';for await(const part of req)text+=part;calls.push(JSON.parse(text));res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'Desktop member model answered'},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const url=`http://127.0.0.1:${server.address().port}/v1`,settings={provider:'openai-compatible',base_url:url,key_env:'SHARED_FIXTURE_API_KEY',model:'fixture-model'};
 await require('../src/main/localCredentials').createCredentialStore(path.join(base,'credentials.json'),protection).set(settings.key_env,'public-fixture-secret',url);
 const app=new EventEmitter();Object.assign(app,{isPackaged:false,getPath:()=>base,getAppPath:()=>path.resolve(__dirname,'..')});
 const service=new EventEmitter();Object.assign(service,{open:new Map([[b.id,{shared:b}]]),live:id=>id===b.id?b:null,forRoot:async()=>b.id});const handlers=new Map(),previous=process.env.INTEGRA_ENGINE;process.env.INTEGRA_ENGINE=engine;
 t.after(async()=>{app.emit('will-quit');previous===undefined?delete process.env.INTEGRA_ENGINE:process.env.INTEGRA_ENGINE=previous;server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(base,{recursive:true,force:true});});
 await require('../src/main/vaultAiHost').install({app,ipcMain:{handle:(name,handler)=>handlers.set(name,handler)},dialog:{},getWindow:()=>null,loadState:async()=>({prefs:{assistant:settings}}),service,vault:{isOpen:true,root:b.root},ready:Promise.resolve(),protection});
 connect(a,b);await until(()=>ai.status(a).available);
 const state=ai.status(a),result=await ai.request(a,'ask',{message:'Question',note:'Only this selected excerpt',history:[],modelRevision:state.models[0].revision},state.context);
 assert.equal(result.text,'Desktop member model answered');assert.equal(calls.length,1);assert.deepEqual(calls[0].tools,undefined);assert.equal(calls[0].messages.at(-1).content,'Question');assert.equal(JSON.stringify(state).includes('public-fixture-secret'),false);
 await handlers.get('vault-ai:configure')(null,b.id,false);await until(()=>!ai.status(a).available);
});
for(const provider of ['chatgpt-plan','claude-plan'])test(provider+' is routed from an admitted peer through its signed-in host only',{skip:!engine&&'Set INTEGRA_VAULT_AI_TEST_ENGINE'},async t=>{
 const r=await room(t),a=await r.member('Alice'),b=await r.member('Bob',{}, {creator:false}),base=await fs.mkdtemp(path.join(os.tmpdir(),'integra-plan-peer-')),calls=[];
 const app=new EventEmitter();Object.assign(app,{isPackaged:false,getPath:()=>base,getAppPath:()=>path.resolve(__dirname,'..')});const service=new EventEmitter();Object.assign(service,{open:new Map([[b.id,{shared:b}]]),live:id=>id===b.id?b:null});
 const previous=process.env.INTEGRA_ENGINE;process.env.INTEGRA_ENGINE=engine;t.after(async()=>{app.emit('will-quit');previous===undefined?delete process.env.INTEGRA_ENGINE:process.env.INTEGRA_ENGINE=previous;await fs.rm(base,{recursive:true,force:true});});
 await require('../src/main/vaultAiHost').install({app,ipcMain:{handle:()=>{}},loadState:async()=>({prefs:{assistant:{provider,model:provider==='claude-plan'?'sonnet':'fixture-model'}}}),service,vault:{isOpen:false},ready:Promise.resolve(),subscriptions:{[provider]:{sharedStatus:async()=>({connected:true,revision:'host-account-fixture'}),completeShared:async(args,guard,shared)=>{guard();calls.push({args,shared});return {text:'Signed-in host answered',tool_calls:[]};}}},protection:{encrypt:async s=>s,decrypt:async s=>s}});
 connect(a,b);await until(()=>ai.status(a).available);const state=ai.status(a);assert.equal(state.models[0].provider,provider==='claude-plan'?'Claude plan':'ChatGPT plan');const result=await ai.request(a,'ask',{message:'Member question',modelRevision:state.models[0].revision},state.context);assert.equal(result.text,'Signed-in host answered');assert.equal(calls.length,1);assert.deepEqual(calls[0].args.tools,[]);assert.equal(calls[0].shared.id,b.id);assert.equal(calls[0].args.messages.at(-1).content,'Member question');
});
