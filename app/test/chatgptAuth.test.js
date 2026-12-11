'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {identity,createChatGPTAuth}=require('../src/main/chatgptAuth');
const {completePlan}=require('../src/main/chatgptPlan');
const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'};
const jwt=claims=>{const head=Buffer.from(JSON.stringify({kid:'fixture',alg:'RS256'})).toString('base64url'),body=Buffer.from(JSON.stringify(claims)).toString('base64url'),data=head+'.'+body;return data+'.'+crypto.sign('sha256',Buffer.from(data),privateKey).toString('base64url');};
const claims={iss:'https://auth.openai.com',aud:'oaiapp_fixture',sub:'local-test-user',exp:Math.floor(Date.now()/1000)+3600,nonce:'nonce'};
const reply=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const jwks=async()=>reply({keys:[jwk]});
test('ChatGPT identity rejects forged signature, nonce, issuer, audience and expiry',async()=>{
 assert.equal((await identity(jwt(claims),claims.aud,'nonce',jwks)).subject,claims.sub);
 for(const change of [{nonce:'wrong'},{iss:'https://evil.example'},{aud:'another-app'},{exp:0}])await assert.rejects(identity(jwt({...claims,...change}),claims.aud,'nonce',jwks),/Invalid/);
 const broken=jwt(claims).split('.');broken[2]='AA';await assert.rejects(identity(broken.join('.'),claims.aud,'nonce',jwks),/signature/);
});
test('official OAuth uses PKCE and verified identity, encrypts credentials, rejects bad state and disconnects',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-oauth-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'account.json');let authorize;
 const auth=createChatGPTAuth({file,protection:{encrypt:async s=>Buffer.from(s).toString('base64'),decrypt:async s=>Buffer.from(s,'base64').toString()},
  openExternal:async url=>{authorize=new URL(url);assert.equal(authorize.origin,'https://auth.openai.com');assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');
   const callback=new URL(authorize.searchParams.get('redirect_uri'));callback.search=new URLSearchParams({state:'wrong',code:'wrong',client_id:'oaiapp_fixture'});assert.equal((await fetch(callback)).status,400);
   callback.search=new URLSearchParams({state:authorize.searchParams.get('state'),code:'fixture-code',client_id:'oaiapp_fixture'});await fetch(callback);},
  fetcher:async(url,options)=>{assert.equal(new URL(url).origin,'https://auth.openai.com');assert.equal(options.redirect,'error');
   if(url.endsWith('/jwks.json'))return jwks();const form=options.body;assert.equal(crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url'),authorize.searchParams.get('code_challenge'));
   return reply({access_token:'private-access-fixture',refresh_token:'private-refresh-fixture',expires_in:3600,token_type:'Bearer',scope:'openid chatgpt.tokens.use.direct',id_token:jwt({...claims,nonce:authorize.searchParams.get('nonce')})});}});
 assert.equal((await auth.signIn()).sharing,true);assert.equal((await auth.access()).token,'private-access-fixture');const saved=await fs.readFile(file,'utf8');assert.equal(saved.includes('private-access-fixture'),false);assert.equal(saved.includes('private-refresh-fixture'),false);
 await auth.disconnect();assert.equal((await auth.status()).connected,false);await assert.rejects(auth.access(),/Continue/);
});
test('cancelled sign-in cannot save credentials after an in-flight token exchange',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-oauth-cancel-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));let release,started;
 const waiting=new Promise(r=>{started=r;});
 const auth=createChatGPTAuth({file:path.join(dir,'account.json'),protection:{encrypt:async s=>s,decrypt:async s=>s},openExternal:async value=>{const u=new URL(value),c=new URL(u.searchParams.get('redirect_uri'));c.search=new URLSearchParams({state:u.searchParams.get('state'),code:'code',client_id:'oaiapp_fixture'});await fetch(c);},fetcher:async()=>{started();return new Promise(r=>{release=r;});}});
 const signed=auth.signIn();await waiting;await auth.disconnect();release(reply({}));await assert.rejects(signed,/cancelled/);assert.equal((await auth.status()).connected,false);
});
test('plan inference keeps tokens out of results, disables storage and requires terminal completion',async()=>{
 let sent;
 const response={status:'completed',model:'fixture-model',output:[{type:'message',content:[{type:'output_text',text:'Answer'}]},{type:'function_call',call_id:'c1',name:'read_note',arguments:'{"path":"Plan.md"}'}],usage:{input_tokens:10,output_tokens:3}};
 const fetcher=async(url,options)=>{assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(options.redirect,'error');sent=JSON.parse(options.body);assert.equal(options.headers.Authorization,'Bearer private');return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\n');};
 const result=await completePlan({auth:{access:async()=>({token:'private'})},args:{model:'fixture-model',messages:[{role:'user',content:'Only this question'}],tools:[{type:'function',function:{name:'read_note',parameters:{type:'object'}}}]},fetcher});
 assert.equal(sent.store,false);assert.equal(sent.stream,true);assert.equal(result.text,'Answer');assert.equal(result.tool_calls[0].arguments.path,'Plan.md');assert.equal(JSON.stringify(result).includes('private'),false);
 await assert.rejects(completePlan({auth:{access:async()=>({token:'private'})},args:{model:'fixture-model',messages:[]},fetcher:async()=>new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')}),/interrupted/);
 let called=false;await assert.rejects(completePlan({auth:{access:async()=>{called=true;}},args:{model:'x',messages:[]},guard:()=>{throw new Error('Vault changed');}}),/changed/);assert.equal(called,false);
});
test('disconnect invalidates a request waiting for settings before any provider disclosure',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-account-switch-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const handlers=new Map();let release,prompted=false,fetched=false;
 const host=require('../src/main/chatgptPlan').registerChatGPT({ipcMain:{handle:(n,f)=>handlers.set(n,f)},app:{getPath:()=>dir,on:()=>{}},shell:{},dialog:{showMessageBox:async()=>{prompted=true;return {response:1};}},getWindow:()=>null,vault:{isOpen:false},loadState:()=>new Promise(r=>{release=r;}),protection:{encrypt:async s=>s,decrypt:async s=>s},fetcher:async()=>{fetched=true;throw new Error('Unexpected request');}});
 const pending=host.hostCalls['subscription.complete']({model:'fixture'},()=>{});
 await handlers.get('subscriptions:action')(null,'disconnect');release({prefs:{assistant:{provider:'chatgpt-plan',model:'fixture'}}});
 await assert.rejects(pending,/connection changed/);assert.equal(prompted,false);assert.equal(fetched,false);
});
