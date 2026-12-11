'use strict';
// Disposable source-app acceptance: real IPC, source engine, local synthetic provider only.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const http = require('node:http'), assert = require('node:assert/strict');
const { once } = require('node:events');
const { launch } = require('./gui_cdp');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const HARNESS = path.resolve(__dirname, '..');
(async () => {
  const out = path.join(HARNESS, 'ops/probes/chunk1-20261021');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-chunk1-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  await fs.mkdir(profile); await fs.mkdir(vault); await fs.mkdir(out, { recursive:true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Fixture\nTemporary acceptance vault.\n');
  await fs.writeFile(path.join(vault, 'A.md'), 'Alpha old.\n');
  await fs.writeFile(path.join(vault, 'B.md'), 'Beta old.\n');
  const engine = path.join(scratch, 'engine');
  await fs.writeFile(engine, `#!/bin/sh\ncd '${HARNESS}'\nexec '${HARNESS}/.venv/bin/python' '${HARNESS}/runtime.py' "$@"\n`, { mode:0o700 });
  let app, calls = 0, failure = null;
  const checks = [];
  const tool = (id,name,args) => ({ id, type:'function', function:{name,arguments:JSON.stringify(args)} });
  const proxy = http.createServer(async (req,res) => {
    try {
      let raw=''; for await (const b of req) raw+=b;
      const body=JSON.parse(raw); calls++;
      const tools = calls===1 ? [tool('readA','read_note',{path:'A.md'}),tool('readB','read_note',{path:'B.md'})]
        : calls===2 ? [tool('change','propose_change_set',{objective:'Update the two fixture labels',changes:[
          {path:'A.md',edits:[{old_text:'Alpha old.',new_text:'Alpha new.'}]},
          {path:'B.md',edits:[{old_text:'Beta old.',new_text:'Beta new.'}]},
        ]})] : [];
      const text=tools.length ? '' : 'The two notes are ready for review.';
      const usage={prompt_tokens:20,completion_tokens:10};
      if(body.stream) {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        const delta = tools.length ? {tool_calls:tools.map((t,index)=>({...t,index}))} : {content:text};
        res.end('data: '+JSON.stringify({model:'chunk1-fixture',choices:[{index:0,delta,finish_reason:tools.length?'tool_calls':'stop'}],usage})+'\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify({model:'chunk1-fixture',choices:[{message:{role:'assistant',content:text,...(tools.length?{tool_calls:tools}:{})},finish_reason:tools.length?'tool_calls':'stop'}],usage}));
      }
    } catch(e) {res.writeHead(500);res.end(JSON.stringify({error:{message:e.message}}));}
  });
  async function stop() {
    if (!app) return;
    app.page.close(); app.main.close(); const child=app.child; app=null;
    if(child.exitCode!==null || child.signalCode!==null)return;
    const exit=once(child,'exit'); process.kill(-child.pid,'SIGTERM');
    const timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{}},5000);
    try {await exit;} finally {clearTimeout(timer);}
  }
  async function start(root = vault) {
    app=await launch('chunk1',{vault:root,profile,engine,out,demo:false,appPath:GUI,
      env:{CHUNK1_API_KEY:'synthetic-only',TYPESAFE_API_KEY:'',EXPAND_API_KEY:'',INTEGRA_RUNTIME_CONFIG:path.join(scratch,'runtime.toml')}});
  }
  async function until(expression) {assert(await app.until(expression,20000),'Timed out: '+expression);}
  async function page(id) {
    await app.page.js(`document.querySelector('.settings-dialog')?.close();document.querySelector('#settings').click();document.querySelector('[data-section="${id}"]').click();true`);
  }
  async function submitNew(text,scope) {
    await app.page.js(`(()=>{const f=[...document.querySelectorAll('.instruction-editor')].find(f=>f.querySelector('[aria-label="New instruction"]'));f.querySelector('textarea').value=${JSON.stringify(text)};f.querySelector('select').value=${JSON.stringify(scope)};f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);
    await until(`document.querySelector('.instructions-notice')?.textContent==='Saved'`);
  }
  try {
    await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
    const prefs={provider:'openai-compatible',base_url:`http://127.0.0.1:${proxy.address().port}/v1`,key_env:'CHUNK1_API_KEY',model:'chunk1-fixture',verifier:'rules',timeout:15};
    await fs.writeFile(path.join(profile,'state.json'),JSON.stringify({prefs:{assistant:prefs}}));
    await fs.writeFile(path.join(scratch,'runtime.toml'),'[runtime]\nverifier="rules"\n');
    await start();
    await page('instructions'); await until(`!!document.querySelector('[aria-label="New instruction"]')`);
    await submitNew('Use source citations.','vault'); await submitNew('Use British spelling.','app');
    let state=await app.page.js('window.integra.assistant.instructions()');
    assert.deepEqual(state.rules.map(r=>r.scope).sort(),['app','vault']);
    checks.push('Persistent instruction UI adds explicit app/vault scopes through actual IPC.');
    // A competing revision must fail without overwriting either saved data or the typed draft.
    await app.page.js(`(async()=>{const s=await window.integra.assistant.instructions();await window.integra.assistant.saveInstruction({text:'Concurrent instruction.',scope:'vault',expected_revision:s.revision});const f=[...document.querySelectorAll('.instruction-editor')].find(f=>f.querySelector('[aria-label="Saved instruction"]'));f.querySelector('textarea').value='Unsaved stale draft';f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);
    await until(`document.querySelector('.instructions-page').textContent.includes('Instructions changed')`);
    assert(await app.page.js(`!![...document.querySelectorAll('.instruction-editor textarea')].find(t=>t.value==='Unsaved stale draft')`));
    state=await app.page.js('window.integra.assistant.instructions()'); assert(!state.rules.some(r=>r.text==='Unsaved stale draft'));
    checks.push('Stale saves preserve the typed draft and do not overwrite saved instructions.');
    await app.clickText('.instructions-page button','Reload instructions');
    await until(`document.querySelector('.instructions-notice')?.textContent===''`);
    await app.shot('instructions');
    await stop(); await start(); await page('instructions');
    await until(`!!document.querySelector('[aria-label="New instruction"]')`);
    state=await app.page.js('window.integra.assistant.instructions()'); assert.equal(state.rules.length,3);
    checks.push('Saved instructions survive actual application restart.');
    // Edit and forget from the actual controls after restart.
    await app.page.js(`(()=>{const f=[...document.querySelectorAll('.instruction-editor')].find(f=>f.querySelector('textarea')?.value==='Use source citations.');[...document.querySelectorAll('.instruction-editor textarea')].find(t=>t.value==='Use British spelling.').value='Unsent app draft';f.querySelector('textarea').value='Use precise citations.';f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);
    await until(`document.querySelector('.instructions-notice')?.textContent==='Saved'`);
    assert(await app.page.js(`!![...document.querySelectorAll('.instruction-editor textarea')].find(t=>t.value==='Unsent app draft')`),'Saving one instruction must preserve another unsaved draft');
    await app.page.js(`(()=>{const f=[...document.querySelectorAll('.instruction-editor')].find(f=>f.querySelector('textarea')?.value==='Concurrent instruction.');[...f.querySelectorAll('button')].find(b=>b.textContent==='Forget').click();})()`);
    await until(`(async()=>{const s=await window.integra.assistant.instructions();return s.rules.length===2 && s.rules.some(r=>r.text==='Use precise citations.')})()`);
    checks.push('UI correction and forgetting update the durable store and preserve unrelated unsaved drafts.');
    const other = path.join(scratch,'other-vault'); await fs.mkdir(other);
    await fs.writeFile(path.join(other,'Welcome.md'),'# Other fixture vault\n');
    await stop(); await start(other); await page('instructions');
    await until(`!!document.querySelector('[aria-label="New instruction"]')`);
    state=await app.page.js('window.integra.assistant.instructions()');
    assert.deepEqual(state.rules.map(r=>[r.scope,r.text]),[['app','Use British spelling.']]);
    checks.push('An unrelated vault exposes only the explicitly app-wide rule, not vault instructions or unsaved drafts.');
    await stop(); await start();
    await app.page.js(`(async()=>{document.querySelector('.settings-dialog')?.close();const {openSettings}=await import('./js/settings.js');openSettings({settings:()=>new Promise((_,reject)=>{window.rejectOldSettings=reject}),instructions:async()=>({revision:0,rules:[]}),conversationState:async()=>({rules:[]}),onEvent:()=>()=>{}},'roles');})()`);
    await until(`typeof window.rejectOldSettings==='function'`);
    await app.page.js(`document.querySelector('[aria-label="Back to Settings"]').click();document.querySelector('[data-section="instructions"]').click();true`);
    await until(`!!document.querySelector('[aria-label="New instruction"]')`);
    await app.page.js(`window.rejectOldSettings(new Error('Obsolete settings read'));true`);
    await until(`document.querySelector('.settings-head h3')?.textContent==='Instructions' && !!document.querySelector('[aria-label="New instruction"]')`);
    checks.push('A late settings-page failure cannot replace the page the person navigated to.');
    await page('roles'); await until(`document.querySelector('.role-report')?.textContent.includes('Fixed checks only') || document.querySelector('.role-report')?.textContent.includes('rules')`);
    assert(await app.page.js(`document.querySelector('.role-report').textContent.includes('chunk1-fixture')`));
    await app.page.js(`document.querySelector('[aria-label="Answer checker"]').value='auto';document.querySelector('.model-roles').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`);
    await until(`(async()=> (await window.integra.assistant.settings()).settings.verifier==='auto')()`);
    await until(`document.querySelector('.role-report')?.textContent.includes('saved settings and local capability checks')`);
    await app.shot('model-roles');
    checks.push('Model-role UI reads actual saved configuration and persists the executed checker policy.');
    // Return to deterministic checks before invoking the local synthetic provider.
    await app.page.js(`(async()=>{const s=await window.integra.assistant.settings();await window.integra.assistant.settings({settings:{...s.settings,verifier:'rules'},providerProfiles:s.providerProfiles});document.querySelector('.settings-dialog').close();})()`);
    await app.page.js(`(()=>{const p=document.querySelector('#prompt');p.value='Update the two fixture labels together.';p.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#send').click();})()`);
    await until(`document.querySelectorAll('.change-set-cards .msg').length===2 && [...document.querySelectorAll('.change-set button')].some(b=>b.textContent==='Accept change'&&!b.disabled)`);
    assert.equal(calls,3);
    await app.page.js(`document.querySelectorAll('.change-set-cards .msg')[0].querySelector('button').click();true`);
    await until(`document.querySelector('.change-set > p')?.textContent.includes('1 of 2 accepted')`);
    assert.equal(await fs.readFile(path.join(vault,'A.md'),'utf8'),'Alpha new.\n');
    await fs.writeFile(path.join(vault,'B.md'),'External change.\n');
    await app.page.js(`document.querySelectorAll('.change-set-cards .msg')[1].querySelector('button').click();true`);
    await until(`document.querySelector('.change-set > ul')?.textContent.includes('B.md — Conflict')`);
    await app.clickText('.change-set button','Prepare recovery request');
    const recovery=await app.page.js(`document.querySelector('#prompt').value`);
    assert(recovery.includes('B.md')&&!recovery.includes('A.md'));
    assert.equal(await fs.readFile(path.join(vault,'B.md'),'utf8'),'External change.\n');
    checks.push('Grouped review accepts A, refuses externally changed B, and prepares recovery for B only.');
    await stop(); await start();
    await until(`!document.querySelector('.resume-line')?.hidden`);
    assert(await app.clickText('.resume-line button','Resume'));
    await until(`document.querySelector('.change-set > ul')?.textContent.includes('A.md — Accepted') && document.querySelector('.change-set > ul')?.textContent.includes('B.md — Conflict')`);
    await app.shot('grouped-recovery');
    assert.equal(await fs.readFile(path.join(vault,'A.md'),'utf8'),'Alpha new.\n');
    assert.equal(calls,3,'restoring a review must not spend another model request');
    checks.push('Restart/resume restores partial grouped decisions without repeating accepted edits or model calls.');
    assert(await app.page.js(`(async()=>{const {assistantChanges}=await import('./js/assistantChanges.js');const host=document.createElement('div');const controller=assistantChanges({bubble(){const row=document.createElement('div');host.append(row);return row},prompt:document.createElement('textarea'),syncAction(){}});const p={path:'Same.md',change_set:{id:'same-objective',objective:'Repeat',size:1}};controller.attach(p,'first',document.createElement('div'),false);controller.decide(p,'first','accepted');controller.beginTurn();controller.attach(p,'second',document.createElement('div'),false);return host.children.length===2 && host.children[0].textContent.includes('1 of 1 accepted') && host.children[1].textContent.includes('0 of 1 accepted');})()`));
    checks.push('Two successive turns with the same group definition keep independent review progress.');
    assert.deepEqual(app.errors(),[]);
  } catch(error) {failure=String(error.stack||error);console.error(failure);if(app)await app.shot('failure').catch(()=>{});}
  finally {
    const log=app?.output||'';
    await stop(); proxy.closeAllConnections(); await new Promise(r=>proxy.close(r));
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify({checks,providerRequests:calls,failure},null,2));
    await fs.writeFile(path.join(out,'app.log'),log);
    await fs.rm(scratch,{recursive:true,force:true});
  }
  if(failure)process.exitCode=1;else console.log(JSON.stringify({checks,providerRequests:calls},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
