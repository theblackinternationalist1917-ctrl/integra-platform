'use strict';
// Explicit isolated GUI/engine paths; never launches the shared checkout or installed app.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
(async () => {
  const gui = path.resolve(process.argv[2]), engineRoot = path.resolve(process.argv[3]), out = path.resolve(process.argv[4]);
  const packagedApp = process.argv[5] && path.resolve(process.argv[5]);
  const adaptive = process.argv[6] === '--adaptive';
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-work-orders-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile); await fs.mkdir(out, { recursive: true });
  const notes = { 'Welcome.md': '# Project research\n', 'Reading A.md': 'The launch is in November. Training must finish first.\n',
    'Reading B.md': 'The launch is in December. The date still needs confirmation.\n' };
  for (const [name, content] of Object.entries(notes)) await fs.writeFile(path.join(vault, name), content);
  let page, child, log = '', held = false;
  const calls = [], requests = [];
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const b of req) raw += b;
    const input = JSON.parse(raw);
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    const context = JSON.parse(input.messages.at(-1).content), order = context.assignment;
    calls.push(order.id); requests.push(input);
    if (!held && (adaptive ? order.id.startsWith('followup_') : order.id === 'assess')) { held = true; return; }
    if (adaptive && order.id === 'assess' && !Object.keys(context.handoffs).some(id => id.startsWith('followup_'))) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({
        decision: 'validate', reason: 'Resolve the source conflict before writing the research draft',
        uncertainties: ['The November and December dates disagree'],
        followup: { question: 'Check both source dates and retain the unresolved contradiction',
          rationale: 'The original research needs an explicit source comparison', inputs: Object.keys(context.sources),
          criteria: { artifact: 'Launch date validation' } }
      }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 40 } }));
      return;
    }
    const value = { decision: 'complete', reason: 'Draft covers the assigned evidence and preserves the conflict.',
      artifact: { name: order.criteria.artifact, content: 'Sources disagree: November versus December. Confirm the launch date before scheduling training.' },
      evidence: Object.entries(context.sources).map(([p, s]) => ({ path: p, revision: s.revision, quote: s.content.trim() })),
      uncertainties: ['The two source notes disagree on the launch date.'] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(value) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 80, completion_tokens: 40 } }));
  });
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const shim = path.join(scratch, 'engine');
  await fs.writeFile(shim, '#!/bin/sh\nexec ' + quote(path.join(engineRoot, '.venv/bin/python')) + ' ' + quote(path.join(engineRoot, 'runtime.py')) + ' "$@"\n');
  await fs.chmod(shim, 0o700);
  async function until(expression) {
    for (let i = 0; i < 400; i++) { if (await page.js(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression + '\n' + (await page.js('document.body.innerText')).slice(-1800));
  }
  async function start() {
    const port = await freePort();
    const env = { ...process.env, FIXTURE_API_KEY: 'fixture-only' };
    if (packagedApp) delete env.INTEGRA_ENGINE; else env.INTEGRA_ENGINE = shim;
    child = spawn(packagedApp ? path.join(packagedApp, 'Contents/MacOS/Integra') : path.join(gui, 'node_modules/.bin/electron'), [...(packagedApp ? [] : [gui]), '--vault', vault, '--open', 'Welcome.md',
      '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 400 && !page; i++) {
      await delay(100);
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* booting */ }
    }
    assert(page); await until("!!document.querySelector('.assistant-workflows-toggle')");
    await page.js("window.integra.assistant.warm()");
    await page.js("document.querySelector('.assistant-head button.is-on:not(.assistant-expand)')?.click();true");
    await page.js("if(!document.querySelector('.body-row.is-assistant-wide'))document.querySelector('.assistant-expand')?.click();true");
    await delay(600);
    const composer = await page.js("(()=>{const r=document.querySelector('#composer').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...composer });
    await page.js("document.querySelector('.assistant-workflows-toggle').focus();true");
    await delay(400);
    await until("(()=>{const b=document.querySelector('.assistant-workflows-toggle'),r=b.getBoundingClientRect();return r.width>0 && r.height>0 && r.right<=innerWidth && b.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})})()");
    await page.js("document.querySelector('.assistant-workflows-toggle').click();true");
    await until("!!document.querySelector('[aria-label=\"Research workflows\"]:not([hidden])')");
  }
  async function stop() {
    page?.close(); page = null;
    if (!Number.isInteger(child?.pid) || child.pid <= 0) return;
    const alive = () => execFileSync('ps', ['-axo', 'pgid='], { encoding: 'utf8' })
      .trim().split(/\s+/).some(group => Number(group) === child.pid);
    const signal = kind => {
      try { process.kill(-child.pid, kind); }
      catch (error) { if (error.code !== 'ESRCH' && !(error.code === 'EPERM' && !alive())) throw error; }
    };
    signal('SIGTERM');
    const deadline = Date.now() + 3000;
    while (alive() && Date.now() < deadline) await delay(50);
    if (alive()) {
      signal('SIGKILL');
      const forcedDeadline = Date.now() + 1000;
      while (alive() && Date.now() < forcedDeadline) await delay(50);
      if (alive()) throw new Error('Disposable app process group survived SIGKILL');
    }
  }
  let cleanupPromise;
  function cleanup() {
    return cleanupPromise ||= (async () => {
      try { await stop(); }
      finally {
        model.closeAllConnections(); model.close();
        await fs.writeFile(path.join(out, 'app.log'), log);
        await fs.rm(scratch, { recursive: true, force: true });
      }
    })();
  }
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(signal, () => { cleanup().finally(() => process.exit(code)); });
  }
  async function create(objective, cap = '') {
    await page.js("[...document.querySelectorAll('[aria-label=\"Research workflows\"] button')].find(b=>b.textContent==='Start a research workflow').click();true");
    await until("!!document.querySelector('.g-ask textarea[name=objective]')");
    await page.js(`document.querySelector('.g-ask textarea[name=objective]').value=${JSON.stringify(objective)};document.querySelector('.g-ask textarea[name=sources]').value='Reading A.md\\nReading B.md';document.querySelector('.g-ask input[name=limit]').value=${JSON.stringify(cap)};document.querySelector('.g-ask form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`);
    await until("!document.querySelector('.g-ask')");
    return (await page.js('window.integra.assistant.workflows()')).find(r => r.objective === objective).id;
  }
  try {
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
      provider: 'openai-compatible', base_url: `http://127.0.0.1:${model.address().port}/v1`, key_env: 'FIXTURE_API_KEY',
      model: 'workflow-fixture', verifier: 'rules' } } }));
    await start(); const id = await create('Research the conflicting launch dates');
    for (let i = 0; i < 400 && !held; i++) await delay(100);
    assert(held);
    const before = (await page.js(`window.integra.assistant.workflow(${JSON.stringify(id)})`)).workflow;
    assert.equal(before.orders[0].state, 'completed');
    assert.equal(before.usage.tokens_complete, true); assert.equal(before.usage.in_flight.length, 1);
    if (adaptive) {
      assert.equal(before.adaptations, 1); assert.equal(before.orders.length, 4);
      assert.equal(before.orders.find(o => o.id.startsWith('followup_')).state, 'running');
    }
    const processes = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean);
    const descendants = new Set([child.pid]);
    for (let changed = true; changed;) { changed = false; for (const p of processes) if (descendants.has(+p[2]) && !descendants.has(+p[1])) { descendants.add(+p[1]); changed = true; } }
    const engines = processes.filter(p => descendants.has(+p[1]) && p[3].includes(packagedApp ? '/Contents/Resources/engine/integra-engine' : 'runtime.py'));
    assert.equal(engines.length, 1); process.kill(+engines[0][1], 'SIGKILL');
    await stop(); await start();
    await until(`document.querySelector('article[data-workflow-id="${id}"]')?.textContent.includes('interrupted')`);
    await page.js(`[...document.querySelectorAll('article[data-workflow-id="${id}"] button')].find(b=>b.textContent==='Resume').click();true`);
    await until(`document.querySelector('article[data-workflow-id="${id}"]')?.textContent.includes('completed')`);
    const after = (await page.js(`window.integra.assistant.workflow(${JSON.stringify(id)})`)).workflow;
    assert.equal(after.state, 'completed'); assert.equal(calls.filter(c => c === 'extract').length, 1);
    assert.deepEqual(after.orders[0].result, before.orders[0].result); assert.equal(after.usage.requests, adaptive ? 6 : 4);
    if (adaptive) {
      assert.equal(after.adaptations, 1); assert.equal(after.orders.length, 4);
      assert.equal(after.decisions.find(d => d.action === 'validate').outcome, 'scheduled');
      assert.equal(after.orders.find(o => o.id === 'assess').depends_on.length, 2);
    }
    assert.equal(after.usage.cost_complete, false, 'unreceipted crash request is not counted as free');
    assert.equal(after.usage.tokens_complete, false, 'the lost receipt must leave token accounting incomplete');
    assert.deepEqual(after.usage.in_flight, []);
    await page.js(`[...document.querySelectorAll('article[data-workflow-id="${id}"] button')].find(b=>b.textContent==='Inspect drafts').click();true`);
    await until("!!document.querySelector('.g-ask textarea[readonly]')");
    assert((await page.js("document.querySelector('.g-ask textarea[readonly]').value")).includes('Sources disagree'));
    await page.js("[...document.querySelectorAll('.g-ask button')].find(b=>b.textContent==='Close').click();true");
    await until("!document.querySelector('.g-ask')");
    const limited = await create('Research with one request first', '1');
    await until(`document.querySelector('article[data-workflow-id="${limited}"]')?.textContent.includes('budget exhausted')`);
    await page.js(`[...document.querySelectorAll('article[data-workflow-id="${limited}"] button')].find(b=>b.textContent==='Inspect drafts').click();true`);
    await until("!!document.querySelector('.g-ask input[type=number]')");
    await page.js(`document.querySelector('.g-ask input[type=number]').value='${adaptive ? 5 : 3}';[...document.querySelectorAll('.g-ask button')].find(b=>b.textContent==='Update limit').click();true`);
    await until("!document.querySelector('.g-ask')");
    await page.js(`[...document.querySelectorAll('article[data-workflow-id="${limited}"] button')].find(b=>b.textContent==='Resume').click();true`);
    await until(`document.querySelector('article[data-workflow-id="${limited}"]')?.textContent.includes('completed')`);
    const budgetResult = (await page.js(`window.integra.assistant.workflow(${JSON.stringify(limited)})`)).workflow;
    assert.equal(budgetResult.usage.requests, adaptive ? 5 : 3); assert.equal(budgetResult.state, 'completed');
    for (const [name, content] of Object.entries(notes)) assert.equal(await fs.readFile(path.join(vault, name), 'utf8'), content);
    assert.equal((await fs.readdir(vault)).length, 3);
    const png = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, 'workflows.png'), Buffer.from(png.data, 'base64'));
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, measuredAt: new Date().toISOString(), gui, engineRoot, packagedApp, adaptive, visibleControls: true,
      calls, requests, before, after, budgetResult, engineKilled: true, appRestarted: true, noCanonicalNotesChanged: true }, null, 2));
    console.log('Workflow crash/resume and aggregate-budget GUI proof passed.');
  } catch (error) {
    log += '\nBenchmark failure: ' + error.stack;
    throw error;
  } finally {
    await cleanup();
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
