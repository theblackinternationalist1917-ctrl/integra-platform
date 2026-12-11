'use strict';
// Source or installed app + real engine, disposable profile/vault, deterministic staged provider.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay, GUI } = require('./gui_cdp');
(async () => {
  const installed = process.argv[2] !== '--source', app = installed ? path.resolve(process.argv[2]) : GUI;
  const out = path.resolve(process.argv[3]), scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-planning-app-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  await fs.mkdir(profile); await fs.mkdir(vault); await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Disposable planning fixture\n');
  let logicalCalls = 0, held = false, resumed = false, child, page, log = '', branchResponse = null, expansionWaiting = null;
  const requests = [];
  const outline = { title: 'Move home', summary: 'Prepare and move.', branches: [{ title: 'Packing', summary: 'Protect possessions.' }, { title: 'Transport', summary: 'Move safely.' }] };
  const replies = [{ goals: [{ title: 'Collect cartons', detail: 'Enough.', kind: 'task' }, { title: 'Wrap glassware', detail: 'Protected.', kind: 'milestone' }] },
    { goals: [{ title: 'Hire van', detail: 'Booked.', kind: 'task' }, { title: 'Reserve loading bay', detail: 'Reserved.', kind: 'milestone' }] }];
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const b of req) raw += b;
    const input = JSON.parse(raw);
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    logicalCalls++;
    requests.push(input);
    if (logicalCalls === 3 && !resumed) { held = true; return; }
    if (logicalCalls === 5) { expansionWaiting = res; return; }
    const value = logicalCalls === 1 ? outline : logicalCalls === 2 ? replies[0] : logicalCalls <= 4 ? replies[1] : branchResponse;
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'fixture', choices: [{ message: { role: 'assistant', content: JSON.stringify(value) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
  });
  await new Promise(r => model.listen(0, '127.0.0.1', r));
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: { provider: 'openai-compatible', base_url: `http://127.0.0.1:${model.address().port}/v1`, key_env: 'FIXTURE_API_KEY', model: 'planning-fixture', verifier: 'rules' } } }));
  const shim = path.join(scratch, 'engine');
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  if (!installed) { await fs.writeFile(shim, '#!/bin/sh\nexec ' + quote(path.resolve('.venv/bin/python')) + ' ' + quote(path.resolve('runtime.py')) + ' "$@"\n'); await fs.chmod(shim, 0o700); }
  async function until(expression) {
    for (let i = 0; i < 400; i++) { if (await page.js(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression + '\n' + (await page.js('document.body.innerText')).slice(-1800));
  }
  async function start() {
    const port = await freePort();
    child = spawn(installed ? path.join(app, 'Contents/MacOS/Integra') : path.join(GUI, 'node_modules/.bin/electron'),
      [...(installed ? [] : [GUI]), '--vault', vault, '--open', 'Welcome.md', '--use-mock-keychain', '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FIXTURE_API_KEY: 'fixture-only-no-secret', ...(!installed ? { INTEGRA_ENGINE: shim } : {}) } });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 400 && !page; i++) { await delay(100); try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* booting */ } }
    assert(page); await until("!!window.integra?.goals && !!document.querySelector('.cm-content')");
    await page.js("document.querySelector('section.goals').hidden&&document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'G',shiftKey:true,bubbles:true}));true");
    await until("!document.querySelector('section.goals').hidden");
  }
  async function stop() { page?.close(); page = null; if (child?.exitCode === null) { const done = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await done; } }
  async function wizard() {
    await until("[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Draft one with AI')||b.textContent.includes('Draft with AI'))");
    await page.js("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Draft one with AI')||b.textContent.includes('Draft with AI')).click();true");
    await until("!!document.querySelector('.gw textarea')");
  }
  try {
    await start(); await wizard();
    await page.js("document.querySelector('.gw textarea').value='Move house with weekly milestones';[...document.querySelectorAll('.gw label')].find(e=>e.textContent.includes('Save progress between stages')).querySelector('input').checked=true;[...document.querySelectorAll('.gw label')].find(e=>e.textContent.includes('Add problem sets')).querySelector('input').checked=false;document.querySelector('.gw form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true");
    for (let i = 0; i < 400 && !held; i++) await delay(100);
    assert(held, 'second branch request in flight');
    const before = await page.js('window.integra.goals.drafts()'); assert.equal(before.length, 1); assert.equal(before[0].completed, 1);
    const partial = JSON.parse(await fs.readFile(path.join(profile, 'planning', before[0].id + '.json'), 'utf8')).state.pipeline.done[0];
    const processes = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
      .map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean);
    const descendants = new Set([child.pid]);
    for (let changed = true; changed;) {
      changed = false;
      for (const p of processes) if (descendants.has(Number(p[2])) && !descendants.has(Number(p[1]))) { descendants.add(Number(p[1])); changed = true; }
    }
    const engines = processes.filter(p => descendants.has(Number(p[1])) && (p[3].includes('integra-engine') || p[3].includes('runtime.py')));
    assert.equal(engines.length, 1, 'one engine below the launched app (including the source Electron launcher)');
    const engine = engines[0]; process.kill(Number(engine[1]), 'SIGKILL');
    await until("!!document.querySelector('.gw-draft')");
    await stop(); resumed = true; await start(); await wizard();
    await until("!!document.querySelector('.gw-draft')");
    await page.js("[...document.querySelectorAll('.gw-draft button')].find(b=>b.textContent==='Resume draft').click();true");
    await until("[...document.querySelectorAll('.gw button')].some(b=>b.textContent==='Open plan')");
    assert.equal(logicalCalls, 4, 'only unfinished branch regenerated after app/engine restart');
    assert((await page.js("document.querySelector('.gw').textContent")).includes('Requested milestones are missing'));
    await page.js("[...document.querySelectorAll('.gw button')].find(b=>b.textContent==='Open plan').click();true");
    await until("document.querySelectorAll('.gm-node').length>=6");
    const plans = await page.js('window.integra.goals.list()'); assert.equal(plans.length, 1);
    assert.equal(plans[0].children[0].children[0].title, 'Collect cartons');
    const drafts = await page.js('window.integra.goals.drafts()'); assert.equal(drafts[0].status, 'saved');
    assert.equal((await page.js(`window.integra.goals.resumeDraft(${JSON.stringify(drafts[0].id)})`)).plan.id, plans[0].id);
    assert.equal(logicalCalls, 4); assert.equal((await page.js('window.integra.goals.list()')).length, 1);
    assert.equal(plans[0].children[0].id, partial.id);
    assert.deepEqual(plans[0].children[0].children.map(g => g.id), partial.goals.map(g => g.id), 'finished branch IDs survive restart');
    const target = plans[0].children[0].id, keptId = plans[0].children[0].children[0].id, otherId = plans[0].children[1].id;
    const personal = structuredClone(plans[0]); personal.children[0].children[0].note = 'Keep my packing note'; personal.children[0].children[0].status = 'done';
    await page.js(`window.integra.goals.save(${JSON.stringify(personal)})`);
    branchResponse = { goals: [{ id: keptId, title: 'Collect cartons', detail: 'Strong cartons.', kind: 'task', offset_days: 3 }, { id: 'labelgoal1', title: 'Label each box', detail: 'Room and contents.', kind: 'task', offset_days: 6 }] };
    async function menu(label) {
      await page.js(`document.querySelector('.gm-node[data-id="${target}"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:300}));true`);
      await until(`[...document.querySelectorAll('.ex-menu button')].some(b=>b.textContent.includes(${JSON.stringify(label)}))`);
      await page.js(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent.includes(${JSON.stringify(label)})).click();true`);
    }
    await menu('Write this branch with AI');
    for (let i = 0; i < 300 && !expansionWaiting; i++) await delay(100);
    assert(expansionWaiting, 'branch expansion in flight');
    const edited = (await page.js('window.integra.goals.list()'))[0];
    edited.children[1].title = 'My transport revision'; edited.canvas.positions[otherId] = { x: 1234, y: 567 };
    edited.canvas.positions[keptId] = { x: 987, y: 321 };
    await page.js(`window.integra.goals.save(${JSON.stringify(edited)})`);
    expansionWaiting.writeHead(200, { 'Content-Type': 'application/json' });
    expansionWaiting.end(JSON.stringify({ id: 'fixture', choices: [{ message: { role: 'assistant', content: JSON.stringify(branchResponse) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
    await until("!!document.querySelector('.gm-node[data-id=labelgoal1]')");
    const expanded = (await page.js('window.integra.goals.list()'))[0];
    const unchanged = result => {
      assert.equal(result.children[1].title, 'My transport revision');
      assert.deepEqual(result.children[1], edited.children[1]);
      assert.deepEqual(result.canvas.positions[otherId], { x: 1234, y: 567 });
      assert.deepEqual(result.canvas.positions[keptId], { x: 987, y: 321 });
      const kept = result.children[0].children.find(g => g.id === keptId);
      assert.equal(kept.note, 'Keep my packing note'); assert.equal(kept.status, 'done');
    };
    unchanged(expanded);
    branchResponse = { goals: expanded.children[0].children.map(g => ({ id: g.id, title: g.id === keptId ? 'Collect stronger cartons' : g.title, detail: 'Repaired detail.', kind: g.kind, offset_days: 6 })) };
    await menu('Repair this branch with AI');
    await until("!!document.querySelector('.g-ask textarea')");
    await page.js("document.querySelector('.g-ask textarea').value='Make the carton requirement more specific';document.querySelector('.g-ask form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true");
    await until(`document.querySelector('.gm-node[data-id="${keptId}"]')?.textContent.includes('Collect stronger cartons')`);
    const repaired = (await page.js('window.integra.goals.list()'))[0]; unchanged(repaired);
    const repairMessages = requests[5].messages;
    assert.match(repairMessages.find(m => m.role === 'system').content, /fix one stated problem/);
    const repairPrompt = repairMessages.find(m => m.role === 'user').content;
    assert(repairPrompt.includes('The branch to write: Packing'), 'repair targets the requested branch');
    assert(repairPrompt.includes(keptId), 'repair receives existing goal identities');
    assert(repairPrompt.includes('What is wrong with it:\nMake the carton requirement more specific'), 'submitted repair problem reaches the provider');
    assert.equal(logicalCalls, 6); assert.equal((await page.js('window.integra.goals.list()')).length, 1);
    const png = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, 'resumed-plan.png'), Buffer.from(png.data, 'base64'));
    const result = { passed: true, measuredAt: new Date().toISOString(), installed, app, logicalCalls, before, drafts, plan: plans[0], appRestarted: true, killedEnginePid: Number(engine[1]), unfinishedBranchOnly: true, completedBranchIdsKept: true, branchExpandAndRepairViaMenus: true, unrelatedEditsAndPlacementKept: true, personalFieldsKept: true, expanded, repaired, duplicatePlanCount: 0 };
    result.repairRequestChecked = true;
    await fs.writeFile(path.join(out, 'provider-requests.json'), JSON.stringify(requests, null, 2));
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  } finally { await stop(); model.closeAllConnections(); model.close(); await fs.writeFile(path.join(out, 'app.log'), log); await fs.rm(scratch, { recursive: true, force: true }); }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
