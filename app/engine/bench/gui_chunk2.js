'use strict';
// Real Electron/IPC/engine acceptance with disposable vaults and a localhost fixture provider.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const http = require('node:http'), assert = require('node:assert/strict'), { once } = require('node:events');
const { launch } = require('./gui_cdp');
const GUI = '/Users/anonymous/Documents/Integra GUI', APP_ROOT = process.env.CHUNK2_APP ? path.join(path.dirname(path.dirname(process.env.CHUNK2_APP)), 'Resources/app') : GUI, ROOT = path.resolve(__dirname, '..');
(async () => {
  const out = path.join(ROOT, 'ops/probes/chunk2-20261021/' + (process.env.CHUNK2_APP ? 'packaged' : 'native')); await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-chunk2-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault'), other = path.join(scratch, 'other');
  for (const p of [profile, vault, other]) await fs.mkdir(p);
  for (const p of [vault, other]) await fs.writeFile(path.join(p, 'Welcome.md'), '# Temporary acceptance vault\n');
  await fs.writeFile(path.join(vault, 'Source.md'), 'The private marker is SOURCE_TUESDAY.\n');
  const engine = process.env.CHUNK2_ENGINE || path.join(scratch, 'engine');
  if (!process.env.CHUNK2_ENGINE) await fs.writeFile(engine, `#!/bin/sh\ncd '${ROOT}'\nexec '${ROOT}/.venv/bin/python' '${ROOT}/runtime.py' "$@"\n`, { mode: 0o700 });
  const requests = [], checks = []; let app, failure, task, supportReport;
  const proxy = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const bytes of req) raw += bytes;
      const body = JSON.parse(raw); requests.push(body);
      const usage = { prompt_tokens: 20, completion_tokens: 5 }; let text = 'Ready.';
      if (body.messages[0]?.content?.includes('research worker')) {
        const context = JSON.parse(body.messages.at(-1).content);
        text = JSON.stringify({decision:'complete',reason:'Fixture source reading',artifact:{name:context.assignment.criteria.artifact,content:context.sources['Source.md'].content},
          evidence:Object.entries(context.sources).map(([p,s])=>({path:p,revision:s.revision,quote:s.content.trim()})),uncertainties:[]});
      }
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ model: 'chunk2-fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
      } else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ model: 'chunk2-fixture', choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage })); }
    } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: { message: e.message } })); }
  });
  async function stop() {
    if (!app) return; app.page.close(); app.main.close(); const child = app.child; await fs.appendFile(path.join(out, 'app.log'), app.output); app = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit'); process.kill(-child.pid, 'SIGTERM');
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  async function start(open = vault) {
    app = await launch('chunk2', { vault: open, profile, engine, out, demo: false, appPath: GUI, executable: process.env.CHUNK2_APP || null,
      env: { CHUNK2_API_KEY: 'fixture-only', TYPESAFE_API_KEY: '', EXPAND_API_KEY: '', INTEGRA_RECURRING_DIR: path.join(scratch, 'ledger'), INTEGRA_RUNTIME_CONFIG: path.join(scratch, 'runtime.toml') } });
    await app.page.js('window.events=[];window.integra.assistant.onEvent(e=>window.events.push(e));true');
  }
  const until = async exp => assert(await app.until(exp, 20000), 'Timed out: ' + exp);
  async function settings() {
    await app.page.js(`document.querySelector('.settings-dialog')?.close();document.querySelector('#settings').click();document.querySelector('[data-section="memory"]').click();true`);
    await until(`!!document.querySelector('[data-memory-id="new"]')`);
  }
  async function ask() {
    await app.page.js(`window.events=[];window.integra.assistant.turn('Reply Ready.',{});true`);
    await until(`window.events.some(e=>e.type==='done')`);
    assert.equal(await app.page.js(`window.events.find(e=>e.type==='done').status`), 'completed');
  }
  try {
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ prefs: { assistant: { provider: 'openai-compatible', base_url: `http://127.0.0.1:${proxy.address().port}/v1`, model: 'chunk2-fixture', key_env: 'CHUNK2_API_KEY', timeout: 15, verifier: 'rules' } } }));
    await fs.writeFile(path.join(scratch, 'runtime.toml'), '[runtime]\nverifier="rules"\n');
    await start(); await settings();
    await app.page.js(`(()=>{const f=document.querySelector('[data-memory-id="new"]');f.querySelector('textarea').value='PERSONAL_JO';f.querySelector('select').value='app';f.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));})()`);
    await until(`document.querySelector('.instructions-page').textContent.includes('Saved')`);
    await app.page.js(`(async()=>{const s=await window.integra.assistant.memory();await window.integra.assistant.saveMemory({text:'SOURCE_FACT_TUESDAY',scope:'vault',path:'Source.md',quote:'SOURCE_TUESDAY',expected_revision:s.revision});})()`);
    await settings(); await until(`document.querySelectorAll('[data-memory-id]').length===3`); await app.shot('memory');
    await app.page.js(`document.querySelector('.settings-dialog').close();true`); await ask();
    assert(JSON.stringify(requests.at(-1).messages).includes('SOURCE_FACT_TUESDAY')); assert(JSON.stringify(requests.at(-1).messages).includes('PERSONAL_JO'));
    checks.push('Memory UI saves scopes; actual engine context includes private personal and current source facts.');
    await fs.writeFile(path.join(vault, 'Source.md'), 'The private marker is SOURCE_TUESDAY. Superseded.\n');
    await settings(); await until(`document.querySelector('.instructions-page').textContent.includes('Source changed')`); await app.shot('stale-memory');
    await app.page.js(`document.querySelector('.settings-dialog').close();true`); await ask();
    assert(!JSON.stringify(requests.at(-1).messages).includes('SOURCE_FACT_TUESDAY'));
    checks.push('A changed source invalidates its fact in the actual next model request, even with the excerpt still present.');
    // The scheduler's real private store, ledger, durable task and publication run through IPC.
    task = await app.page.js(`window.integra.tasks.save({name:'Chunk 2 fixture',prompt:'Reply Ready.',schedule:'0 8 * * *',enabled:false,saveTo:'Output',dependencies:['Source.md'],priority:5,budget:{max_requests:2,max_tokens:1000},periodBudget:{tokens:10000,window:'day'}})`);
    if (process.env.CHUNK2_APP) await fs.writeFile(path.join(vault, 'Output'), 'publication blocked by a file');
    else await app.main.js(`(()=>{const p=process.mainModule.require(${JSON.stringify(path.join(APP_ROOT, 'src/main/vault.js'))}).Vault.prototype;globalThis.originalCreate=p.create;p.create=async function(...args){const result=await originalCreate.apply(this,args);if(args[0].startsWith('Output/'))throw new Error('fixture lost save receipt');return result;};})()`);
    await app.page.js(`window.integra.tasks.run(${JSON.stringify(task.id)})`);
    let saved = (await app.page.js('window.integra.tasks.list()'))[0]; assert(saved.resumable); assert.equal(saved.runStage, 'answered');
    const count = requests.length; let output;
    if (process.env.CHUNK2_APP) await fs.unlink(path.join(vault, 'Output'));
    else output = (await fs.readdir(path.join(vault, 'Output')))[0];
    await stop(); await start();
    await app.page.js(`window.integra.tasks.resume(${JSON.stringify(task.id)})`);
    assert.equal(requests.length, count, 'completed answer reused after a full app restart');
    const outputs = await fs.readdir(path.join(vault, 'Output'));
    if (output) assert.deepEqual(outputs, [output]);
    else { assert.equal(outputs.length, 1); output = outputs[0]; }
    saved = (await app.page.js('window.integra.tasks.list()'))[0]; assert(!saved.resumable);
    const ledger = await app.page.js(`window.integra.tasks.runs(${JSON.stringify(task.id)})`);
    assert.equal(ledger.runs.length, 1); assert.equal(ledger.runs[0].attempts, 2); assert.equal(ledger.runs[0].state, 'completed');
    assert.deepEqual(ledger.runs[0].outputs, ['Output/' + output]); assert.equal(ledger.runs[0].usage.tokens, 0);
    const tasks = await app.page.js('window.integra.assistant.tasks()'); assert(tasks.some(t=>t.id.startsWith('scheduled-')));
    checks.push(process.env.CHUNK2_APP ? 'Bundled ledger/task checkpoints survive app restart; failed publication resumes without another inference and retains measured attempt usage.' : 'Real ledger/task checkpoints survive app restart; lost save receipt retries without inference or duplicate output and retains measured attempt usage.');
    await app.page.js(`window.integra.tasks.changed(${JSON.stringify(task.id)})`);
    assert.equal(requests.length, count, 'unchanged refresh spent no inference');
    await fs.appendFile(path.join(vault, 'Source.md'), 'New dependency revision.\n');
    await app.page.js(`window.integra.tasks.changed(${JSON.stringify(task.id)})`);
    assert.equal(requests.length, count + 1, 'changed source refreshed the previous occurrence');
    checks.push('Changed-source refresh spends no request for unchanged revisions and refreshes the existing occurrence when a selected source moves.');
    // Real source support check on a saved private draft. No model inference is requested.
    const definition = { objective: 'Check source grounding', orders: [{id:'one',question:'Read',rationale:'Check',inputs:['Source.md'],criteria:{artifact:'Draft'}}], budget:{max_requests:1} };
    const workflow = await app.page.js(`(async()=>{const id=await window.integra.assistant.startWorkflow(${JSON.stringify(definition)});return id;})()`);
    await until(`(async()=>{const r=(await window.integra.assistant.workflow(${JSON.stringify(workflow)})).workflow;return r.state!=='running'&&r.state!=='queued'})()`);
    const research = (await app.page.js(`window.integra.assistant.workflow(${JSON.stringify(workflow)})`)).workflow;
    assert.equal(research.state, 'completed'); assert.equal(research.usage.requests, 1);
    const support = supportReport = (await app.page.js(`window.integra.assistant.checkWorkflow(${JSON.stringify(workflow)},'one')`)).report;
    assert(support.checked > 0 || support.status === 'unchecked'); assert.equal(support.semantic_support_verified, false);
    await fs.appendFile(path.join(vault, 'Source.md'), 'Changed after the draft.\n');
    const stale = (await app.page.js(`window.integra.assistant.checkWorkflow(${JSON.stringify(workflow)},'one')`)).report;
    assert.equal(stale.status, 'unchecked'); assert.deepEqual(stale.stale, ['Source.md']);
    checks.push('Actual research source-check protocol reads a saved draft and rejects changed source revisions without another generation request.');
    await app.page.js(`document.getElementById('view-tasks').click();true`); await until(`!!document.querySelector('.tk-item')`);
    await app.clickText('.tk-actions button', 'Run history'); await until(`document.querySelector('.tk').textContent.includes('Recent runs')`); await app.shot('scheduled-history');
    await app.clickText('.tk-actions button', 'Edit'); await until(`!!document.querySelector('[aria-label="Notes it reads"]')`);
    await app.page.js(`document.querySelector('.tk-form details').open=true;true`); await app.shot('scheduled-controls');
    checks.push('Scheduled form and history render the saved source, priority, caps, checkpoints and outputs through the preload API.');
    await stop(); await start(other); await settings();
    const facts = (await app.page.js('window.integra.assistant.memory()')).facts; assert.deepEqual(facts.map(f=>f.text), ['PERSONAL_JO']);
    checks.push('After a full restart into another vault, only the app-scoped personal fact is visible.');
  } catch (e) { failure = e.stack || String(e); console.error(failure); }
  finally {
    await stop(); proxy.closeAllConnections(); proxy.close();
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ checks, failure: failure || null, requests: requests.length, engine, supportReport, evidenceMode:process.env.CHUNK2_APP ? 'real packaged application and rebuilt engine; localhost synthetic provider' : 'real native source app and source engine; localhost synthetic provider' }, null, 2));
    await fs.rm(scratch, {recursive:true,force:true});
  }
  if(failure)process.exitCode=1;else console.log(JSON.stringify({checks:checks.length,requests:requests.length}));
})().catch(e=>{console.error(e);process.exitCode=1;});
