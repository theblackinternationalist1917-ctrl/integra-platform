'use strict';
// Real packaged app + bundled engine, deterministic local model fixture. No external inference.
// Stage a four-note compilation, accept one note, SIGKILL the engine, restart the entire app,
// recover from Saved work in a new chat and accept the remaining exact proposals.
const fs = require('node:fs/promises'), fss = require('node:fs');
const path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { freePort, session, delay } = require('./gui_cdp');
(async () => {
  const app = path.resolve(process.argv[2]), scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-task-app-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  const out = path.resolve(process.argv[3] || 'bench/results/packaged-task-recovery-20261016');
  await fs.mkdir(out, { recursive: true }); await fs.mkdir(profile); await fs.mkdir(vault);
  const notes = { 'Compiled/Alpha.md': '# Alpha\n\nA first summary.\n', 'Compiled/Beta.md': '# Beta\n\nA second summary.\n',
    'Compiled/Gamma.md': '# Gamma\n\nA third summary.\n', 'Compiled/Index.md': '# Index\n\n[[Alpha]] [[Beta]] [[Gamma]]\n' };
  const active = process.argv.includes('--active');
  let calls = 0, held = false, crashed = false;
  const model = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw); calls++;
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    const hasTools = input.messages.some(m => m.role === 'tool');
    if (active && hasTools && !crashed) { held = true; return; } // killed while awaiting its next model step
    const remaining = Object.entries(notes).filter(([p]) => !fss.existsSync(path.join(vault, p)));
    const batch = active && !fss.existsSync(path.join(vault, 'Compiled/Alpha.md')) ? remaining.slice(0, 1) : remaining;
    const message = hasTools ? { role: 'assistant', content: 'The four notes are ready for review.' }
      : { role: 'assistant', content: null, tool_calls: batch.map(([p, text], i) => ({
        id: 'write' + i, type: 'function', function: { name: 'propose_edit', arguments: JSON.stringify({ path: p, new_text: text, reason: 'Compile the requested note.' }) } })) };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'fixture', choices: [{ message, finish_reason: hasTools ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
  });
  await new Promise(r => model.listen(0, '127.0.0.1', r));
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: `http://127.0.0.1:${model.address().port}/v1`, key_env: 'FIXTURE_API_KEY', model: 'recovery-fixture', verifier: 'rules' } } }));
  let child, page, log = '';
  async function start() {
    const port = await freePort();
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--user-data-dir=' + profile, '--remote-debugging-port=' + port], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FIXTURE_API_KEY: 'fixture-only-no-secret' } });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 300; i++) {
      await delay(100);
      try {
        const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html'));
        if (target) { page = await session(target.webSocketDebuggerUrl); break; }
      } catch { /* booting */ }
    }
    assert(page, 'packaged renderer started');
    await until("!!window.integra?.assistant && !!document.querySelector('.assistant-tasks-toggle')");
    await page.js("document.querySelector('.assistant-head button.is-on')?.click();true");
  }
  async function until(expr) {
    for (let i = 0; i < 300; i++) { if (await page.js(expr)) return; await delay(100); }
    throw new Error('Timed out: ' + expr + '\n' + (await page.js('document.body.innerText')).slice(-1500));
  }
  async function stop() {
    page?.close(); page = null;
    if (child && child.exitCode === null) { const exited = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await exited; }
  }
  try {
    await start();
    await page.js("window.__events=[]; window.integra.assistant.onEvent(e=>window.__events.push(e)); true");
    if (active) {
      console.log('Awaiting native full-access confirmation for the disposable fixture vault.');
      await page.js("window.__fullAccess=false;window.integra.assistant.mode(false,'full-access').then(()=>window.__fullAccess=true);true");
      await until('window.__fullAccess');
    }
    await page.js("document.querySelector('#prompt').value='Compile Alpha, Beta, Gamma and an index into Compiled/. Write the four notes.'; document.querySelector('#prompt').dispatchEvent(new Event('input')); document.querySelector('#send').click(); true");
    if (active) {
      for (let i = 0; i < 300 && !held; i++) await delay(100);
      assert(held, 'compilation still running after its first confirmed write');
    } else {
    await until("window.__events.some(e=>e.type==='done')");
    assert.equal((await page.js("window.__events.filter(e=>e.type==='proposal').length")), 4);
    await page.js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Accept change'&&!b.disabled).click();true");
    await until("window.__events.some(e=>e.type==='applied')");
    }
    const before = await fs.readFile(path.join(vault, 'Compiled/Alpha.md'), 'utf8');
    const processes = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n');
    const engine = processes.map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).find(m => m && Number(m[2]) === child.pid && m[3].includes('integra-engine'));
    assert(engine, 'identified this app’s bundled engine'); crashed = true; process.kill(Number(engine[1]), 'SIGKILL');
    await until("window.__events.some(e=>e.type==='unavailable')");
    await stop(); await start();
    await page.js("document.querySelector('.assistant-tasks-toggle').click();true");
    await until("!!document.querySelector('.assistant-tasks article')");
    await page.js("[...document.querySelectorAll('.assistant-tasks button')].find(b=>b.textContent==='Inspect').click();true");
    const resumedCalls = calls;
    if (active) {
      await until("document.querySelector('#prompt').value==='Continue the saved task.' && !document.querySelector('#send').disabled");
      await page.js("window.__events=[]; window.integra.assistant.onEvent(e=>window.__events.push(e)); document.querySelector('#send').click();true");
      await until("window.__events.some(e=>e.type==='done')");
    }
    await until("[...document.querySelectorAll('button')].filter(b=>b.textContent==='Accept change'&&!b.disabled).length===3");
    for (let i = 0; i < 3; i++) {
      await page.js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Accept change'&&!b.disabled).click();true"); await delay(400);
    }
    const saved = await page.js('window.integra.assistant.tasks()');
    assert.equal(saved[0].state, 'completed'); if (!active) assert.equal(calls, resumedCalls, 'review recovery uses no model calls');
    assert.equal(await fs.readFile(path.join(vault, 'Compiled/Alpha.md'), 'utf8'), before, 'completed note unchanged');
    for (const [p, text] of Object.entries(notes)) assert.equal(await fs.readFile(path.join(vault, p), 'utf8'), text);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, 'recovered.png'), Buffer.from(data, 'base64'));
    const engineFile = path.join(app, 'Contents/Resources/engine/integra-engine');
    const result = { fixture: 'deterministic local HTTP provider', app, bundledEngineSha256: crypto.createHash('sha256').update(await fs.readFile(engineFile)).digest('hex'),
      killedEnginePid: Number(engine[1]), killedDuringActiveTurn: active, appRestarted: true, recoveredFromNewChat: true, notes: 4, earlierNoteUnchanged: true, inferenceCallsDuringRecovery: calls - resumedCalls, task: saved[0] };
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  } finally { await stop(); model.closeAllConnections(); model.close(); await fs.writeFile(path.join(out, 'app.log'), log); await fs.rm(scratch, { recursive: true, force: true }); }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
