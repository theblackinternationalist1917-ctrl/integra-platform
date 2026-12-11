'use strict';
// Actual desktop bridge + fresh native engine; isolated profiles/vaults, synthetic inference only.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
(async () => {
  const gui = path.resolve(process.argv[2]), out = path.resolve(process.argv[3]), engine = path.resolve(process.argv[4]);
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-instruction-probe-'));
  const profile = path.join(scratch, 'profile'), a = path.join(scratch, 'a'), b = path.join(scratch, 'b');
  for (const dir of [profile, a, b]) await fs.mkdir(dir);
  for (const dir of [a, b]) await fs.writeFile(path.join(dir, 'Source.md'), 'Fixture launch: November.');
  let page, child, log = '', failure, reviseDuringWorker = false, changedRule, workflow;
  const requests = [], scopes = [];
  const proxy = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw); requests.push(body);
      let context; try { context = JSON.parse(body.messages.at(-1).content); } catch { /* interactive turn */ }
      let result = 'Fixture response.';
      if (context?.assignment) {
        if (reviseDuringWorker) {
          reviseDuringWorker = false;
          changedRule = await page.js(`(async()=>{const s=await window.integra.assistant.instructions();const r=s.rules.find(r=>r.scope==='vault');return window.integra.assistant.saveInstruction({id:r.id,text:'Use corrected origin tags.',scope:'vault',expected_revision:s.revision});})()`);
        }
        result = JSON.stringify({ decision: 'complete', reason: 'Fixture source evidence',
          artifact: { name: context.assignment.criteria.artifact, content: 'Fixture research draft.' },
          evidence: Object.entries(context.sources).map(([name, row]) => ({ path: name, revision: row.revision, quote: row.content })) });
      }
      const usage = { prompt_tokens: 10, completion_tokens: 5 };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ model: 'instruction-fixture', choices: [{ delta: { content: result }, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'instruction-fixture', choices: [{ message: { role: 'assistant', content: result } }], usage }));
      }
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  async function until(expression) {
    for (let i = 0; i < 300; i++) { if (await page.js(expression)) return; await delay(100); }
    throw Error('Probe observation ceiling: ' + expression);
  }
  async function start(vault) {
    const port = await freePort();
    child = spawn(path.join(gui, 'node_modules/.bin/electron'), [gui, '--vault', vault, '--open', 'Source.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
      { detached: true, env: { ...process.env, INTEGRA_ENGINE: engine, INSTRUCTION_PROBE_API_KEY: 'synthetic-only' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 300 && !page; i++) {
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* startup */ }
      if (!page) await delay(100);
    }
    assert(page); await until('!!window.integra?.assistant?.instructions');
    await page.js('window.instructionDone=0;window.integra.assistant.onEvent(e=>{if(e.type==="done"){window.instructionDone++;window.instructionStatus=e.status}});true');
  }
  async function stop() {
    page?.close(); page = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const target = child, exited = once(target, 'exit'); child = null;
    process.kill(-target.pid, 'SIGTERM');
    let timer;
    try { await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Disposable app exit timeout')), 5000); })]); }
    catch (error) { try { process.kill(-target.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } await exited; throw error; }
    finally { clearTimeout(timer); }
  }
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => {
    stop().finally(() => { proxy.closeAllConnections(); proxy.close(); process.exit(code); });
  });
  async function turn(text) {
    const before = await page.js('window.instructionDone');
    await page.js(`window.integra.assistant.turn(${JSON.stringify(text)})`);
    await until(`window.instructionDone>${before}`);
    assert.equal(await page.js('window.instructionStatus'), 'completed');
    return JSON.stringify(requests.at(-1).messages);
  }
  try {
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ prefs: { assistant: { provider: 'openai-compatible', model: 'instruction-fixture',
      base_url: `http://127.0.0.1:${proxy.address().port}/v1`, key_env: 'INSTRUCTION_PROBE_API_KEY', verifier: 'rules', timeout: 15 } } }));
    await start(a);
    await page.js("window.integra.assistant.saveInstruction({text:'Use app-wide spelling.',scope:'app',expected_revision:0})");
    const first = await turn('From now on, add origin tags.'); assert(first.includes('Use app-wide spelling.'));
    scopes.push(await page.js('window.integra.assistant.instructions()'));
    assert.equal(scopes[0].rules.find(r => r.scope === 'vault').text, 'From now on, add origin tags.');
    await page.js('window.integra.assistant.newConversation()');
    const second = await turn('Summarize the source.'); assert(second.includes('From now on, add origin tags.'));
    await stop(); await start(b);
    scopes.push(await page.js('window.integra.assistant.instructions()'));
    assert.deepEqual(scopes[1].rules.map(r => r.scope), ['app']);
    const other = await turn('Summarize the source.'); assert(other.includes('Use app-wide spelling.') && !other.includes('From now on, add origin tags.'));
    await stop(); await start(a);
    scopes.push(await page.js('window.integra.assistant.instructions()')); assert.equal(scopes[2].rules.length, 2);
    const definition = { objective: 'Fixture research', orders: [{ id: 'extract', question: 'Read Source.md', rationale: 'Source findings', inputs: ['Source.md'], criteria: { artifact: 'Findings' } }] };
    reviseDuringWorker = true;
    const id = await page.js(`window.integra.assistant.startWorkflow(${JSON.stringify(definition)})`);
    await until(`(async()=>{const r=await window.integra.assistant.workflow(${JSON.stringify(id)});return r.workflow.state!=='running'})()`);
    const interrupted = (await page.js(`window.integra.assistant.workflow(${JSON.stringify(id)})`)).workflow;
    assert.equal(interrupted.state, 'interrupted'); assert.match(interrupted.error, /instructions changed/); assert.equal(interrupted.orders[0].result, null);
    await page.js(`window.integra.assistant.runWorkflow(${JSON.stringify(id)})`);
    await until(`(async()=>{const r=await window.integra.assistant.workflow(${JSON.stringify(id)});return r.workflow.state!=='running'})()`);
    workflow = (await page.js(`window.integra.assistant.workflow(${JSON.stringify(id)})`)).workflow;
    assert.equal(workflow.state, 'completed'); assert.equal(workflow.orders[0].result.instruction_revision, changedRule.revision);
    assert(JSON.parse(requests.at(-1).messages.at(-1).content).saved_instructions.includes('Use corrected origin tags.'));
    for (const dir of [a, b]) assert.deepEqual(await fs.readdir(dir), ['Source.md']);
  } catch (error) { failure = String(error.stack || error); console.error(failure); }
  finally {
    try { await stop(); } catch (error) { failure ||= String(error.stack || error); }
    proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve));
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: !failure, failure, scopes, workflow, requests,
      engine, engineSha256: createHash('sha256').update(await fs.readFile(engine)).digest('hex'), upstreamRequests: 0 }, null, 2));
    await fs.writeFile(path.join(out, 'app.log'), log);
    await fs.rm(scratch, { recursive: true, force: true });
  }
  if (failure) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
