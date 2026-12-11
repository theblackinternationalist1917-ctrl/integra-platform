'use strict';
// Official local-app OAuth. Credentials never cross preload, a vault, a proxy or an engine process.
const crypto=require('node:crypto'),http=require('node:http');
const {readPrivateJson,writePrivateJson,serialQueue}=require('./collab/privateFile');
const AUTH='https://auth.openai.com',RESOURCE='https://api.openai.com/v1';
const random=()=>crypto.randomBytes(32).toString('base64url');
async function json(response) {
 if(!response.ok)throw new Error(response.status===401?'Reconnect your ChatGPT account.':'ChatGPT connection failed. Try again.');
 const text=await response.text();if(text.length>262144)throw new Error('Invalid ChatGPT response');return JSON.parse(text);
}
async function identity(token,client,nonce,fetcher=fetch,now=Date.now()) {
 if(typeof token!=='string'||token.length>32768)throw new Error('Invalid sign-in identity');
 const parts=token.split('.');if(parts.length!==3)throw new Error('Invalid sign-in identity');
 const header=JSON.parse(Buffer.from(parts[0],'base64url')),claims=JSON.parse(Buffer.from(parts[1],'base64url'));
 if(!['RS256','ES256'].includes(header.alg)||typeof header.kid!=='string')throw new Error('Invalid sign-in signature');
 const jwks=await json(await fetcher(AUTH+'/.well-known/jwks.json',{redirect:'error',signal:AbortSignal.timeout(15000)}));
 const key=jwks.keys?.find(k=>k.kid===header.kid&&(!k.alg||k.alg===header.alg)&&(!k.use||k.use==='sig')&&(header.alg==='RS256'?k.kty==='RSA':k.kty==='EC'&&k.crv==='P-256'));
 if(!key||!crypto.verify('sha256',Buffer.from(parts[0]+'.'+parts[1]),{key:crypto.createPublicKey({key,format:'jwk'}),...(header.alg==='ES256'?{dsaEncoding:'ieee-p1363'}:{})},Buffer.from(parts[2],'base64url')))throw new Error('Invalid sign-in signature');
 const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud],seconds=Math.floor(now/1000);
 if(claims.iss!==AUTH||!audience.includes(client)||(audience.length>1&&claims.azp!==client)||!Number.isSafeInteger(claims.exp)||claims.exp<=seconds
  ||(claims.nbf&&claims.nbf>seconds+60)||typeof claims.sub!=='string'||!claims.sub||(nonce!==undefined&&claims.nonce!==nonce))throw new Error('Invalid sign-in identity');
 return {issuer:claims.iss,subject:claims.sub,email:typeof claims.email==='string'?claims.email.slice(0,320):''};
}
function createChatGPTAuth({file,protection,openExternal,fetcher=fetch,timeout=180000,appName='Integra'}) {
 const serial=serialQueue();let pending=null,revision=0,signingIn=false;
 async function read(){const saved=await readPrivateJson(file,'ChatGPT connection',524288);return saved.encrypted?JSON.parse(await protection.decrypt(saved.encrypted)):saved;}
 async function save(record){await writePrivateJson(file,{encrypted:await protection.encrypt(JSON.stringify(record))},524288);}
 const scopes=t=>typeof t.scope==='string'?t.scope.split(/\s+/):[];
 function tokens(t,old={}){if(typeof t.access_token!=='string'||!t.access_token||t.access_token.length>65536||!Number.isFinite(t.expires_in)||t.expires_in<=0||(typeof t.token_type!=='string'||t.token_type.toLowerCase()!=='bearer'))throw new Error('Invalid ChatGPT credentials');return {...old,...t,scope:t.scope??old.scope,refresh_token:t.refresh_token||old.refresh_token,expiresAt:Date.now()+t.expires_in*1000};}
 async function exchange(form){return json(await fetcher(AUTH+'/api/accounts/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(form),redirect:'error',signal:AbortSignal.timeout(30000)}));}
 return {
  status:()=>serial(async()=>{const r=await read();return {connected:Boolean(r.tokens),sharing:Boolean(r.tokens&&scopes(r.tokens).includes('chatgpt.tokens.use.direct')),email:r.identity?.email||''};}),
  async signIn(){if(signingIn)throw new Error('Sign-in is already open.');signingIn=true;const version=++revision;const check=()=>{if(version!==revision)throw new Error('ChatGPT sign-in cancelled.');};try{
   const prior=await serial(read),hostId=prior.hostId||'urn:uuid:'+crypto.randomUUID();await serial(()=>save({...prior,hostId}));
   check();const state=random(),nonce=random(),verifier=random(),client=prior.clientId||prior.pendingClientId||'dynamic_agent_client';let timer,settled=false;
   const callback=new Promise((resolve,reject)=>{
    const server=http.createServer((req,res)=>{
     res.setHeader('Cache-Control','no-store');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");res.setHeader('Referrer-Policy','no-referrer');
     if(req.method!=='GET'||req.url.length>8192||req.headers.host!==`127.0.0.1:${server.address().port}`){res.writeHead(400);res.end();return;}
     const url=new URL(req.url,'http://127.0.0.1');
     if(url.pathname!=='/auth/callback'){res.writeHead(404);res.end();return;}
     const incoming=url.searchParams.get('state')||'';
     if(!/^[A-Za-z0-9_-]{43}$/.test(incoming)||incoming.length!==state.length||!crypto.timingSafeEqual(Buffer.from(incoming),Buffer.from(state))){res.writeHead(400);res.end('Invalid sign-in request.');return;}
     if(settled){res.writeHead(409);res.end();return;}settled=true;
     const code=url.searchParams.get('code'),issued=url.searchParams.get('client_id')||(client!=='dynamic_agent_client'?client:'');
     res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end('Return to Integra to finish connecting.');
     clearTimeout(timer);server.close();pending=null;
     if(url.searchParams.has('error')||!code||code.length>4096||!issued||issued==='dynamic_agent_client'||!/^[A-Za-z0-9_-]{1,256}$/.test(issued)||(client!=='dynamic_agent_client'&&issued!==client))reject(new Error('ChatGPT sign-in was cancelled or incomplete.'));
     else resolve({code,clientId:issued,redirect});
    });
    server.maxConnections=8;server.requestTimeout=10000;server.headersTimeout=5000;
    let redirect;
    const cancel=()=>{if(settled)return;settled=true;clearTimeout(timer);server.close();server.closeAllConnections?.();pending=null;reject(new Error('ChatGPT sign-in cancelled.'));};pending={cancel};
    server.on('error',()=>{cancel();});server.listen(0,'127.0.0.1',async()=>{
     redirect=`http://127.0.0.1:${server.address().port}/auth/callback`;
     const url=new URL(AUTH+'/api/accounts/authorize');
     url.search=new URLSearchParams({client_id:client,...(client==='dynamic_agent_client'?{agent_name_hint:appName}:{}),ext_agent_host_id:hostId,response_type:'code',redirect_uri:redirect,scope:'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',resource:RESOURCE,state,nonce,code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')});
     timer=setTimeout(cancel,timeout);try{await openExternal(url.href);}catch{cancel();}
    });
   });
   const answer=await callback;check();
   // Retain issued registration even if code exchange fails; leave any current identity untouched.
   await serial(()=>{check();return save({...prior,hostId,pendingClientId:answer.clientId});});
   const t=await exchange({grant_type:'authorization_code',client_id:answer.clientId,code:answer.code,code_verifier:verifier,redirect_uri:answer.redirect,resource:RESOURCE});
   check();const verified=await identity(t.id_token,answer.clientId,nonce,fetcher);
   if(prior.identity&&(prior.identity.subject!==verified.subject||prior.identity.issuer!==verified.issuer))throw new Error('Disconnect the current account before connecting a different account.');
   await serial(()=>{check();return save({hostId,clientId:answer.clientId,identity:verified,tokens:tokens(t)});});return this.status();
   }finally{signingIn=false;}
  },
  cancel(){revision++;pending?.cancel();},
  disconnect:()=>{revision++;pending?.cancel();return serial(async()=>{const old=await read();await save({hostId:old.hostId,clientId:old.clientId});});},
  access:()=>serial(async()=>{const version=revision;const check=()=>{if(version!==revision)throw new Error('ChatGPT connection changed.');};let r=await read();check();if(!r.tokens)throw new Error('Continue with ChatGPT in AI settings first.');
   if(r.tokens.expiresAt<Date.now()+60000){if(!r.tokens.refresh_token)throw new Error('Reconnect your ChatGPT account.');
    const fresh=await exchange({grant_type:'refresh_token',client_id:r.clientId,refresh_token:r.tokens.refresh_token,resource:RESOURCE});
    check();if(fresh.id_token){const i=await identity(fresh.id_token,r.clientId,undefined,fetcher);if(i.subject!==r.identity.subject)throw new Error('ChatGPT account changed. Reconnect.');}
    check();r={...r,tokens:tokens(fresh,r.tokens)};await save(r);
   }
   if(!scopes(r.tokens).includes('chatgpt.tokens.use.direct'))throw new Error('Enable ChatGPT plan usage for Integra in ChatGPT settings.');
   check();return {token:r.tokens.access_token,account:r.clientId};
  }),
 };
}
module.exports={createChatGPTAuth,identity,RESOURCE};
