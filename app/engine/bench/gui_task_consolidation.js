'use strict';
// Disposable Electron/IPC/provider acceptance for the canonical task execution path.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const http = require('node:http'), assert = require('node:assert/strict'), { once } = require('node:events');
const { launch } = require('./gui_cdp');
const ROOT = path.resolve(__dirname, '..'), GUI = path.join(path.dirname(ROOT), 'Integra GUI');
(async () => {
  const packaged = process.env.CONSOLIDATION_APP;
  const out = path.join(ROOT, 'ops/probes/task-consolidation-20261023', packaged ? 'packaged' : 'source');
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-consolidation-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  for (const p of [vault, profile]) await fs.mkdir(p);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Disposable acceptance vault\n');
  const engine = process.env.CONSOLIDATION_ENGINE || path.join(scratch, 'engine');
  if (!process.env.CONSOLIDATION_ENGINE) await fs.writeFile(engine, `#!/bin/sh\ncd '${ROOT}'\nexec '${ROOT}/.venv/bin/python' '${ROOT}/runtime.py' "$@"\n`, { mode: 0o700 });
  const requests = [], checks = []; let app, failure, slowEntered = false, releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const proxy = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const bytes of req) raw += bytes;
      const body = JSON.parse(raw); requests.push(body);
      const system = body.messages[0]?.content || '', last = body.messages.at(-1);
      const question = body.messages.findLast(m => m.role === 'user')?.content || '';
      let text = 'BASELINE', calls = [];
      const call = (name, args) => [{ id: 'tool-' + requests.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
      if (system.includes('research worker')) {
        const context = JSON.parse(body.messages.find(m => m.role === 'user').content);
        const result = last.role === 'tool' ? JSON.parse(last.content) : null;
        if (!result) calls = call('search_web', { query: 'example.com example domain' });
        else if (result.results) calls = call('fetch_url', { url: 'https://example.com/' });
        else if (result.content) text = JSON.stringify({ decision: 'complete', reason: 'Fetched public evidence',
          artifact: { name: context.assignment.criteria.artifact, content: 'Example Domain is a domain used for documentation examples.' },
          evidence: [{ path: result.path, revision: result.revision, quote: 'Example Domain' },
            ...Object.entries(context.sources || {}).map(([p, src]) => ({ path: p, revision: src.revision, quote: String(src.content).slice(0, 20) }))], uncertainties: [] });
        else throw new Error('Internet tool failed: ' + JSON.stringify(result));
      } else if (system.includes('HELPER_FIXTURE')) {
        if (system.includes('SLOW_HELPER')) { slowEntered = true; await slow; }
        text = 'Helper fixture result.';
      } else if (question.includes('Use helpers')) {
        const delayed = question.includes('slow');
        if (last.role !== 'tool') calls = call('run_workers', { assignments: [{ task: 'Analyze supplied text',
          instructions: 'HELPER_FIXTURE ' + (delayed ? 'SLOW_HELPER' : ''), prompt: 'Analyze supplied text.' }] });
        else text = 'Final helper answer.';
      } else if (question.startsWith('/acceptance')) {
        if (!system.includes('"acceptance"')) text = 'NO_SKILL_INDEX';
        else if (last.role !== 'tool') calls = call('read_skill', { name: 'acceptance' });
        else text = 'Applied ' + JSON.parse(last.content).instructions;
      }
      const usage = { prompt_tokens: 20, completion_tokens: 5 }, reason = calls.length ? 'tool_calls' : 'stop';
      if (body.stream) {
        const delta = calls.length ? { tool_calls: calls.map((c, index) => ({ ...c, index })) } : { content: text };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ model: 'consolidation-fixture', choices: [{ index: 0, delta, finish_reason: reason }], usage }) + '\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'consolidation-fixture', choices: [{ message: { role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: reason }], usage }));
      }
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  async function stop() {
    if (!app) return;
    app.page.close(); app.main.close(); const child = app.child;
    await fs.appendFile(path.join(out, 'app.log'), app.output); app = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit'); process.kill(-child.pid, 'SIGTERM');
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  const until = async expression => assert(await app.until(expression, 60000), 'Timed out: ' + expression);
  async function start() {
    app = await launch('consolidation', { vault, profile, engine, out, demo: false, appPath: GUI, executable: packaged || null,
      env: { CONSOLIDATION_API_KEY: 'fixture-only', INTEGRA_PROCEDURES_DIR: path.join(scratch, 'procedures'),
        INTEGRA_WORKERS_DIR: path.join(scratch, 'workers'), INTEGRA_RUNTIME_CONFIG: path.join(scratch, 'runtime.toml') } });
    await app.page.js('window.events=[];window.integra.assistant.onEvent(e=>window.events.push(e));true');
  }
  async function turn(message) {
    await app.page.js(`window.events=[];window.integra.assistant.turn(${JSON.stringify(message)},{});true`);
    await until(`window.events.some(e=>e.type==='done')`);
    return app.page.js(`window.events.find(e=>e.type==='done')`);
  }
  // Skills: Settings → Skills writes SKILL.md under the vault's hidden .integra folder; /name in a turn reads it.
  async function skillsPage() {
    await app.page.js(`document.querySelector('.settings-dialog')?.close();document.querySelector('#settings').click();document.querySelector('[data-section="skills"]').click();true`);
    await until(`!!document.querySelector('.skills-page [data-action="new-skill"]') && !document.querySelector('.skills-page button:disabled')`);
  }
  async function saveSkill(token, first) {
    if (first) await app.page.js(`document.querySelector('[data-action="new-skill"]').click();true`);
    const form = first ? `document.querySelector('.skill-editor[data-skill="new"]')` : `document.querySelector('.skill-editor[data-skill="vault/acceptance"]')`;
    await app.page.js(`(()=>{const f=${form};const set=(l,v)=>f.querySelector('[aria-label="'+l+'"]').value=v;set('Name','acceptance');set('Use when','Asked to run the acceptance check');set('Instructions',${JSON.stringify(token)});f.requestSubmit();return true;})()`);
    await until(`document.querySelector('.skills-page [role="status"]').textContent==='Saved.' && document.querySelector('.skills-page').textContent.includes('/acceptance')`);
  }
  try {
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ prefs: { assistant: { provider: 'openai-compatible', base_url: `http://127.0.0.1:${proxy.address().port}/v1`, model: 'consolidation-fixture', key_env: 'CONSOLIDATION_API_KEY', verifier: 'rules', timeout: 20 } } }));
    await fs.writeFile(path.join(scratch, 'runtime.toml'), '[runtime]\nverifier="rules"\n');
    await start();
    const research = await app.page.js(`window.integra.assistant.startWorkflow({objective:'Research example.com using the internet',orders:[{id:'find',question:'Find public evidence',rationale:'Answer from the internet',inputs:[],depends_on:[],criteria:{artifact:'Internet findings'}}],budget:{max_requests:5}})`);
    await until(`(async()=>{const r=await window.integra.assistant.workflow(${JSON.stringify(research)});return r.workflow.state==='completed'})()`);
    // The run reports done a moment before the engine releases the session; a read in that window is refused.
    await until(`window.integra.assistant.task(${JSON.stringify(research)}).then(()=>true,()=>false)`);
    const root = await app.page.js(`window.integra.assistant.task(${JSON.stringify(research)})`);
    assert.equal(root.task.state, 'completed'); assert.equal(root.task.usage.requests, 3); assert.equal(Object.keys(root.task.children).length, 1);
    assert(root.task.children[Object.keys(root.task.children)[0]].result.evidence[0].path.startsWith('https://'));
    checks.push('Internet-only research uses real web search/page reading and records three model requests plus its private result in the canonical task.');
    const count = requests.length; await stop(); await start();
    const reopened = await app.page.js(`window.integra.assistant.resumeTask(${JSON.stringify(research)})`);
    assert.equal(reopened.workflow_id, research); assert.equal(requests.length, count);
    checks.push('Restart opens the saved research through task controls without repeating inference.');
    const helpers = await turn('Use helpers to analyze supplied text.'); assert.equal(helpers.status, 'completed');
    const helperTask = await app.page.js(`window.integra.assistant.task(${JSON.stringify(helpers.task_id)})`);
    assert.equal(helperTask.task.usage.requests, 3); assert.equal(Object.keys(helperTask.task.children).length, 1);
    checks.push('Interactive orchestration, a real helper backend and the final answer share one task and are billed once each.');
    await app.page.js(`window.events=[];window.integra.assistant.turn('Use helpers for slow analysis.',{});true`);
    for (let n = 0; n < 100 && !slowEntered; n++) await new Promise(r => setTimeout(r, 100));
    assert(slowEntered); await app.page.js('window.integra.assistant.cancel()');
    await until(`window.events.some(e=>e.type==='done')`);
    const cancelled = await app.page.js(`window.events.find(e=>e.type==='done')`); releaseSlow();
    await until(`(async()=>{const r=await window.integra.assistant.task(${JSON.stringify(cancelled.task_id)});return r.task.usage.input_tokens===40})()`);
    const stopped = await app.page.js(`window.integra.assistant.task(${JSON.stringify(cancelled.task_id)})`);
    assert.equal(stopped.task.state, 'cancelled'); assert(!Object.values(stopped.task.children)[0].result);
    checks.push('Parent cancellation returns before a delayed backend finishes; the late receipt is retained and no helper result is published.');
    await skillsPage(); await saveSkill('TOKEN_OLD', true); await app.shot('skills');
    await app.page.js(`document.querySelector('.settings-dialog').close();true`);
    await turn('/acceptance please'); assert(await app.page.js(`window.events.some(e=>e.type==='answer'&&e.text.includes('TOKEN_OLD'))`));
    await app.page.js(`(()=>{const p=document.querySelector('#prompt');p.focus();p.value='/acc';p.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
    await until(`[...document.querySelectorAll('.skill-picker .ap-row')].some(r=>r.textContent.includes('/acceptance'))`); await app.shot('skill-picker');
    await app.page.js(`(()=>{const p=document.querySelector('#prompt');p.value='';p.dispatchEvent(new Event('input',{bubbles:true}));p.blur();return true;})()`);
    await skillsPage(); await app.page.js(`document.querySelector('.skill-item[data-skill-name="acceptance"]').open=true;true`); await saveSkill('TOKEN_NEW', false);
    await app.page.js(`document.querySelector('.settings-dialog').close();true`);
    await turn('/acceptance again'); assert(await app.page.js(`window.events.some(e=>e.type==='answer'&&e.text.includes('TOKEN_NEW'))`));
    assert.match(await fs.readFile(path.join(vault, '.integra', 'skills', 'acceptance', 'SKILL.md'), 'utf8'), /^---\nname: acceptance\n[\s\S]*TOKEN_NEW/);
    assert(!JSON.stringify(await app.page.js('window.integra.vault.tree()')).includes('.integra'));
    checks.push('Settings → Skills writes a hidden SKILL.md; the / picker lists it; /name turns read it via read_skill, and an edit changes the next turn.');
    // Research from the prompt box: the + menu's Research, then send — the card is a status line, the report, its sources.
    await app.page.js(`document.querySelector('.plus-menu')?.removeAttribute('hidden');true`);
    await app.clickText('.plus-item', 'Research');
    await app.page.js(`(()=>{const p=document.querySelector('#prompt');p.value='Research example.com using the internet';p.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#send').click();return true;})()`);
    await until(`!!document.querySelector('.research-card .research-draft[aria-label="Research report"]') && document.querySelector('.research-card .research-state').textContent==='Done'`);
    assert(await app.page.js(`(()=>{const c=document.querySelector('.research-card');return c.querySelectorAll('.research-sources li').length>0 && !c.querySelector('select, textarea, input') && [...c.querySelectorAll('button')].some(b=>b.textContent==='Save as note');})()`));
    await app.shot('research-card');
    checks.push('Research started from the prompt box shows one status line, the report with numbered sources and Save as note — no per-run menus or forms.');
    assert.deepEqual((await fs.readdir(vault)).filter(n => !n.startsWith('.')).sort(), ['Welcome.md']);
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, checks, requests: requests.length, scratch }, null, 2));
  } catch (error) { failure = error; await fs.writeFile(path.join(out, 'failure.txt'), error.stack + '\n\nchat:\n' + await app?.page.js(`document.querySelector('#chat')?.innerText || ''`).catch(() => '')); await fs.writeFile(path.join(out, 'requests-on-failure.json'), JSON.stringify(requests, null, 2)); }
  finally { releaseSlow(); await stop(); proxy.close(); }
  if (failure) throw failure;
  console.log(JSON.stringify({ passed: true, checks, out }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
