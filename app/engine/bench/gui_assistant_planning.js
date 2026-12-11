'use strict';
// Installed GUI/bundled engine, synthetic Apple helper and assistant, disposable vault/profile.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
(async () => {
  const app = path.resolve(process.argv[2]), out = path.resolve(process.argv[3]);
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-assistant-plan-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Enzymes\n\nPepsin works in the stomach. The optimum pH of pepsin is 2. Amylase starts digestion in the mouth.\n');
  const helperLog = path.join(scratch, 'helper.jsonl'), helper = path.join(scratch, 'helper'), engine = path.join(scratch, 'engine');
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  await fs.writeFile(helper, '#!/bin/sh\nexec ' + quote(path.resolve('.venv/bin/python')) + ' ' + quote(path.resolve('tests/fixtures/fake_apple.py')) + '\n');
  await fs.chmod(helper, 0o700);
  const binary = path.join(app, 'Contents/Resources/engine/integra-engine');
  await fs.writeFile(engine, '#!/bin/sh\nexport INTEGRA_APPLE_HELPER=' + quote(helper) + '\nexport FAKE_APPLE_LOG=' + quote(helperLog) + '\nexec ' + quote(binary) + ' "$@"\n');
  await fs.chmod(engine, 0o700);
  let calls = 0, wholePlanCalls = 0, child, page, log = '';
  const requests = [];
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw);
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    calls++; requests.push(input);
    const system = input.messages.find(m => m.role === 'system')?.content || '';
    if (system.startsWith('Integra goals planner.')) { wholePlanCalls++; res.writeHead(500); res.end('{}'); return; }
    const made = input.messages.some(m => m.role === 'tool' && m.tool_call_id === 'make-plan');
    const message = made ? { role: 'assistant', content: 'The plan is saved in Goals.' } :
      { role: 'assistant', content: null, tool_calls: [{ id: 'make-plan', type: 'function', function: { name: 'create_plan', arguments: JSON.stringify({ request: 'Learn enzymes from my note', horizon_days: 28 }) } }] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message, finish_reason: made ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
  });
  async function until(expression) {
    for (let i = 0; i < 400; i++) { if (await page.js(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression);
  }
  try {
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
      provider: 'openai-compatible', model: 'fixture-assistant', base_url: `http://127.0.0.1:${model.address().port}/v1`,
      key_env: 'FIXTURE_API_KEY', verifier: 'rules', apple_goals: true } } }));
    const port = await freePort();
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Welcome.md',
      '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INTEGRA_ENGINE: engine, FIXTURE_API_KEY: 'fixture-no-secret' } });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 400 && !page; i++) {
      await delay(100);
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* booting */ }
    }
    assert(page); await until("!!window.integra?.assistant && !!document.querySelector('.assistant-tasks-toggle')");
    await page.js("window.__events=[];window.integra.assistant.onEvent(e=>window.__events.push(e));true");
    await page.js("window.integra.assistant.turn('Make an Integra plan to learn enzymes from Welcome.md.')");
    await until("window.__events.some(e=>e.type==='done')");
    const events = await page.js('window.__events');
    assert.equal(events.find(e => e.type === 'done').status, 'completed');
    assert(!events.some(e => e.type === 'error'), JSON.stringify(events));
    assert(events.some(e => e.type === 'plan_created'), 'assistant persisted the generated plan');
    const plans = await page.js('window.integra.goals.list()');
    assert.equal(plans.length, 1); assert(plans[0].children.length >= 2);
    const helperRequests = (await fs.readFile(helperLog, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(helperRequests.length, plans[0].children.length + 1, 'outline and one checked request per branch');
    assert(helperRequests.some(r => r.prompt.includes('Pepsin works in the stomach')), 'note material reached small pipeline');
    assert.equal(wholePlanCalls, 0); assert.equal(calls, 2);
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, measuredAt: new Date().toISOString(),
      app, binary, engineWrapperOnlyInjectsFixtureHelper: true, calls, wholePlanCalls, plans, helperRequests, events, requests }, null, 2));
    console.log('Installed assistant used the small pipeline and saved exactly one checked plan.');
  } finally {
    page?.close();
    if (child?.exitCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; }
    model.closeAllConnections(); model.close();
    await fs.writeFile(path.join(out, 'app.log'), log); await fs.rm(scratch, { recursive: true, force: true });
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
