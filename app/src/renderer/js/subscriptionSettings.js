// One button that follows the account state, instead of a row of manual steps.
// Claude: Install Claude Code -> Sign in with Claude -> Disconnect. Models load on their own.
export function subscriptionSettings(api,{useModel,onError}) {
 const el=document.createElement('div'),status=document.createElement('p'),privacy=document.createElement('p'),buttons=document.createElement('div');
 let provider='chatgpt-plan',generation=0,state={},busy=false;
 const isClaude=()=>provider==='claude-plan';
 const call=(action,kind=provider)=>kind==='claude-plan'?api.claudeSubscription(action):api.subscriptions(action);
 const make=(text,cls)=>{const b=document.createElement('button');b.type='button';b.textContent=text;if(cls)b.className=cls;buttons.append(b);return b;};
 const primary=make(''),cancel=make('Cancel'),manage=make('Manage access'),locate=make('Locate Claude Code manually…','quiet-action');
 function render(){
  const claude=isClaude(),s=state;
  if(claude)status.textContent=busy?(s.installed?'Finish signing in from the browser window that opened.':'Installing Claude Code. This can take a minute.')
   :s.connected?`Claude connected${s.email?' as '+s.email:''}.`:s.installed?'Sign in with your Claude subscription to use Claude models.':'Integra uses Claude Code to sign in to your Claude subscription. It is not installed yet.';
  else status.textContent=busy?'Finish signing in from the browser window that opened.':s.connected?`${s.email||'ChatGPT account'} · ${s.sharing?'Plan usage enabled':'Plan usage not enabled'}`:'Connect an eligible ChatGPT account.';
  primary.textContent=s.connected?'Disconnect':claude?(s.installed?'Sign in with Claude':'Install Claude Code'):'Continue with ChatGPT';
  primary.disabled=busy;cancel.hidden=!busy;manage.hidden=claude||!s.connected||busy;locate.hidden=!claude||s.installed||busy;
 }
 async function load(kind=provider,version=generation){const choices=await call('models',kind);if(version!==generation)return;if(!choices?.length)throw new Error('No models are available for this account.');useModel(choices);}
 async function refresh(){const version=generation,kind=provider,s=await call('status',kind);if(version!==generation)return;state=s||{};render();if(state.connected)await load(kind,version);}
 const run=task=>async()=>{const version=generation;try{await task(version);}catch(e){if(version===generation)onError(e);}finally{if(version===generation){busy=false;render();}}};
 primary.onclick=run(async version=>{const kind=provider;
  if(state.connected)await call('disconnect',kind);
  else{busy=true;render();if(kind==='claude-plan'&&!state.installed){await call('install',kind);if(version!==generation)return;state={...state,installed:true};render();}await call('connect',kind);}
  if(version!==generation)return;busy=false;await refresh();});
 cancel.onclick=()=>{const kind=provider;generation++;busy=false;render();Promise.resolve(call('cancel',kind)).catch(()=>{}).then(()=>refresh()).catch(onError);};
 manage.onclick=()=>Promise.resolve(call('manage','chatgpt-plan')).catch(onError);
 locate.onclick=run(async()=>{await call('configure','claude-plan');await refresh();});
 el.append(status,privacy,buttons);
 return {el,refresh,setProvider(value){if(provider!==value){provider=value;generation++;state={};busy=false;}
  privacy.textContent=isClaude()?'Uses your Claude subscription through Claude Code. Questions and context are sent to Anthropic. Integra manages tools and edit approvals; credentials remain with Claude Code.'
   :'Uses your ChatGPT plan for eligible requests. Questions and context are sent to OpenAI. Credentials remain on this device and are not shared with vault members.';
  render();
 }};
}
