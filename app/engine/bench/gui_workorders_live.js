'use strict';
// Real-model research in a disposable packaged app. Only the proxy process receives the real key.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
const { trackResponse } = require('./http_delivery');
const PRICES = { input: 0.30, cached_input: 0.006, output: 1.20 }; // Declared conservative peak rates, 2026-10-17.
const PROVIDERS = {
  deepseek: { model: 'deepseek-flash', key: 'DEEPSEEK_API_KEY', url: 'https://api.deepseek.com/v1/chat/completions', rates: PRICES },
  opencode: { model: 'qwen3.8-max', key: 'OPENCODE_GO_API_KEY', url: 'https://opencode.ai/zen/go/v1/chat/completions', rates: null },
  refuseless: { model: 'deepseek-v4.1-flash-fast', key: 'REFUSELESS_API_KEY', url: 'https://api.refuseless.com/v1/chat/completions', rates: null },
  local: { model: 'qwen3.5-2b', local: true, rates: null },
  agent: { model: 'luna-worker-loop', agent: true, rates: null },
  replay: { model: 'archived-worker-replay', replay: true, rates: null },
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
(async () => {
  const app = path.resolve(process.argv[2]), out = path.resolve(process.argv[3]);
  const providerName = process.argv[4] || 'deepseek', selected = PROVIDERS[providerName];
  if (!selected || (!selected.local && !selected.agent && !selected.replay && !process.env[selected.key]) || ((selected.local || selected.replay) && !process.argv[5])) throw new Error('Select deepseek/opencode/refuseless with its credential, local with an existing model path, agent for an interactive worker loop, or replay with an archived response directory');
  const localModel = selected.local ? path.resolve(process.argv[5]) : null;
  const replayDir = selected.replay ? path.resolve(process.argv[5]) : null;
  const fixtureFile = path.join(__dirname, 'fixtures/workorders-migration.json');
  const fixtureBytes = await fs.readFile(fixtureFile), fixture = JSON.parse(fixtureBytes);
  const definition = structuredClone(fixture.definition), resumeBudget = structuredClone(fixture.resume_budget);
  if (!selected.rates) { delete definition.budget.max_usd; delete resumeBudget.max_usd; }
  const providerSession = randomUUID();
  const token = randomBytes(24).toString('hex'), rows = [], snapshots = [];
  const scrub = text => {
    for (const key of Object.values(PROVIDERS).map(p => p.key)) if (process.env[key]) text = text.replaceAll(process.env[key], '[REDACTED]');
    return text.replaceAll(token, '[LOCAL TOKEN]');
  };
  await fs.mkdir(out, { recursive: true });
  const scriptBytes = await fs.readFile(__filename), supportSha256 = {};
  await fs.writeFile(path.join(out, 'probe-source.js'), scriptBytes);
  for (const name of ['gui_cdp.js', 'http_delivery.js']) {
    const bytes = await fs.readFile(path.join(__dirname, name));
    supportSha256[name] = hash(bytes);
    await fs.writeFile(path.join(out, 'probe-' + name), bytes);
  }
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-workorders-live-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile);
  if (localModel) {
    assert.equal((await fs.stat(localModel)).size, 1280835840, 'catalogued Qwen 3.5 2B file size');
    await fs.mkdir(path.join(profile, 'models'));
    execFileSync('/bin/cp', ['-c', localModel, path.join(profile, 'models/Qwen3.5-2B-Q4_K_M.gguf')]);
  }
  const notes = { 'Welcome.md': '# Meridian decision research\n', ...fixture.notes };
  for (const [name, text] of Object.entries(notes)) await fs.writeFile(path.join(vault, name), text);
  let child, page, log = '', record, workflowId, cleanupPromise, failure, before, after, uiEvidence, notesUnchanged = false;
  let knownUsd = 0, knownTokens = 0, unknownSpend = false;
  const maxRequests = fixture.resume_budget.max_requests;
  let rowWrites = Promise.resolve(), deliveryLogError;
  function persistRows() {
    const snapshot = scrub(JSON.stringify(rows, null, 2));
    rowWrites = rowWrites.then(() => fs.writeFile(path.join(out, 'provider.json'), snapshot));
    return rowWrites;
  }
  const proxy = http.createServer(async (req, res) => {
    let row;
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + token) {
        res.writeHead(403); res.end('{}'); return;
      }
      let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 300000) throw new Error('Request too large'); }
      const body = JSON.parse(raw);
      if (body.model !== selected.model || body.tools?.length || body.stream || !Number.isInteger(body.max_tokens) || body.max_tokens > 8192) throw new Error('Unexpected model request');
      if (rows.length >= maxRequests || unknownSpend || (selected.rates && knownUsd >= resumeBudget.max_usd) || knownTokens >= resumeBudget.max_tokens) throw new Error('Proxy pre-flight resource limit reached');
      row = { started: new Date().toISOString(), request: body, status: 'in_flight' };
      row.proxyWrite = trackResponse(res, () => { persistRows().catch(error => { deliveryLogError = error.message; }); });
      rows.push(row); await persistRows();
      if (selected.agent || selected.replay) {
        const n = rows.length, pending = path.join(out, `worker-request-${n}.json`), answer = path.join(out, `worker-response-${n}.json`);
        await fs.writeFile(pending, JSON.stringify({ requestNumber: n, model: body.model, messages: body.messages, max_tokens: body.max_tokens }, null, 2));
        let rawReply;
        if (selected.replay) {
          // Replay original replies as bytes, in order. Never invent a replacement for a missing one.
          const archived = path.join(replayDir, `worker-response-${n}.json`);
          rawReply = await fs.readFile(archived, 'utf8');
          row.replay = { path: archived, sha256: hash(Buffer.from(rawReply)) };
          await fs.writeFile(answer, rawReply);
        } else {
          for (;;) { try { rawReply = await fs.readFile(answer, 'utf8'); break; } catch (error) { if (error.code !== 'ENOENT') throw error; await delay(150); } }
        }
        const parsed = JSON.parse(rawReply);
        row.status = 200; row.finished = new Date().toISOString(); row.response = parsed;
        const u = parsed.usage;
        if (Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)) knownTokens += u.prompt_tokens + u.completion_tokens;
        else unknownSpend = true;
        await persistRows(); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(rawReply); return;
      }
      const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env[selected.key], 'User-Agent': 'decision-plane-demo/0.1' };
      if (providerName === 'opencode') headers['x-opencode-session'] = providerSession;
      const reply = await fetch(selected.url, {
        method: 'POST', headers,
        body: JSON.stringify(body), signal: AbortSignal.timeout(620000), // outlasts the app's own 600 s per-request clock
      });
      const rawReply = await reply.text(); let parsed;
      try { parsed = JSON.parse(rawReply); } catch { parsed = null; }
      // Preserve final answers and numeric usage, never the provider's private reasoning text.
      row.status = reply.status; row.finished = new Date().toISOString();
      row.response = parsed ? { model: parsed.model, usage: parsed.usage, error: parsed.error,
        choices: parsed.choices?.map(c => ({ finish_reason: c.finish_reason, message: { role: c.message?.role, content: c.message?.content } })) } : { text: rawReply.slice(0, 2000) };
      const u = parsed?.usage;
      if (reply.ok && Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)) {
        const cached = Math.min(u.prompt_cache_hit_tokens || u.prompt_tokens_details?.cached_tokens || 0, u.prompt_tokens);
        if (selected.rates) {
          row.peakUsd = ((u.prompt_tokens - cached) * PRICES.input + cached * PRICES.cached_input + u.completion_tokens * PRICES.output) / 1e6;
          knownUsd += row.peakUsd;
        }
        knownTokens += u.prompt_tokens + u.completion_tokens;
      } else unknownSpend = true;
      await persistRows(); res.writeHead(reply.status, { 'Content-Type': 'application/json' }); res.end(rawReply);
    } catch (error) {
      if (row) { row.error = String(error.message); row.status = 'unknown'; unknownSpend = true; await persistRows(); }
      res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: String(error.message) } }));
    }
  });
  async function stop() {
    page?.close(); page = null;
    if (!Number.isInteger(child?.pid) || child.pid <= 0) return;
    const alive = () => execFileSync('ps', ['-axo', 'pgid='], { encoding: 'utf8' }).trim().split(/\s+/).some(g => Number(g) === child.pid);
    const signal = kind => { try { process.kill(-child.pid, kind); } catch (e) { if (e.code !== 'ESRCH' && !(e.code === 'EPERM' && !alive())) throw e; } };
    signal('SIGTERM'); let until = Date.now() + 3000;
    while (alive() && Date.now() < until) await delay(50);
    if (alive()) { signal('SIGKILL'); until = Date.now() + 1000; while (alive() && Date.now() < until) await delay(50); if (alive()) throw new Error('Disposable app survived cleanup'); }
  }
  function cleanup() {
    return cleanupPromise ||= (async () => {
      try { await stop(); }
      finally { proxy.closeAllConnections(); proxy.close(); await fs.writeFile(path.join(out, 'app.log'), scrub(log)); await fs.rm(scratch, { recursive: true, force: true }); }
    })();
  }
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => cleanup().finally(() => process.exit(code)));
  async function start() {
    const port = await freePort(), env = { ...process.env, WORKORDER_LIVE_API_KEY: token };
    for (const p of Object.values(PROVIDERS)) delete env[p.key];
    delete env.INTEGRA_ENGINE;
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let spawnError; child.on('error', e => { spawnError = e; }); child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 300 && !page; i++) {
      if (spawnError) throw spawnError;
      await delay(100);
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* startup */ }
    }
    assert(page, 'app opened');
    let ready = false;
    for (let i = 0; i < 300; i++) {
      if (await page.js("!!window.integra?.assistant && !!document.querySelector('.assistant-expand')")) { ready = true; break; }
      await delay(100);
    }
    assert(ready, 'assistant preload and renderer are ready after launch/restart');
    await page.js('window.integra.assistant.warm()');
    await page.js("document.querySelector('.assistant-head button.is-on:not(.assistant-expand)')?.click();if(!document.querySelector('.body-row.is-assistant-wide'))document.querySelector('.assistant-expand')?.click();true");
    await delay(600);
  }
  async function read() { return (await page.js(`window.integra.assistant.workflow(${JSON.stringify(workflowId)})`)).workflow; }
  async function terminal() {
    let previous = '';
    for (let i = 0; i < 480; i++) {
      record = await read();
      const status = `${record.state}: ${record.orders.filter(o => o.state === 'completed').length}/${record.orders.length} drafts, ${record.usage.requests} requests`;
      if (status !== previous) { console.log(new Date().toISOString(), status); snapshots.push({ at: new Date().toISOString(), state: record }); previous = status; }
      if (record.state !== 'running' && record.state !== 'queued' &&
          !(record.state === 'budget_exhausted' && rows.some(row => row.status === 'in_flight'))) return record;
      await delay(1000);
    }
    throw new Error('Live workflow observation ceiling reached');
  }
  try {
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ prefs: { assistant: {
      provider: selected.local ? 'local' : 'openai-compatible', base_url: selected.local ? 'http://localhost:11434/v1' : `http://127.0.0.1:${proxy.address().port}/v1`, key_env: 'WORKORDER_LIVE_API_KEY',
      model: selected.model, max_output_tokens: selected.local ? 4096 : 8192, timeout: 600 /* a long unstreamed draft must be allowed to finish */, verifier: 'rules',
    } } }));
    await start();
    workflowId = await page.js(`window.integra.assistant.startWorkflow(${JSON.stringify(definition)})`);
    before = await terminal(); assert.equal(before.state, 'budget_exhausted'); assert.equal(before.usage.requests, 1);
    assert.equal(before.usage.tokens_complete, true); assert.deepEqual(before.usage.in_flight, []);
    await stop(); await start();
    const restored = await read(); assert.deepEqual(restored.orders, before.orders); assert.deepEqual(restored.decisions, before.decisions);
    await page.js(`window.integra.assistant.controlWorkflow(${JSON.stringify(workflowId)},'budget','Resume within the predeclared six-request live proof limit',${JSON.stringify(resumeBudget)})`);
    await page.js(`window.integra.assistant.runWorkflow(${JSON.stringify(workflowId)})`);
    // The engine acknowledges only after persisting resume, so inspect can run immediately.
    after = await terminal();
    for (const old of before.orders.filter(o => o.state === 'completed')) assert.deepEqual(after.orders.find(o => o.id === old.id), old, 'completed work reused without regeneration');
    for (const [name, text] of Object.entries(notes)) assert.equal(await fs.readFile(path.join(vault, name), 'utf8'), text);
    assert.equal((await fs.readdir(vault)).length, Object.keys(notes).length);
    notesUnchanged = true;
    // Drafts remain inspectable even when a model stops or fails; preserve them before scoring completion.
    const drafts = after.orders.filter(o => o.result?.artifact).map(o => ({ id: o.id, ...o.result }));
    await fs.writeFile(path.join(out, 'drafts.json'), JSON.stringify(drafts, null, 2));
    const memo = drafts.find(d => d.id === 'draft'); if (memo) await fs.writeFile(path.join(out, 'memo.md'), memo.artifact.content + '\n');
    // A finished run is reopened the way a person would: AI activity → Research → the run, whose card joins the chat.
    await page.js("document.getElementById('view-ai').click();true"); await delay(300);
    await page.js("[...document.querySelectorAll('.hx-tabs button')].find(b => b.dataset.section === 'research').click();true");
    for (let i = 0; i < 100 && !(await page.js("!!document.querySelector('.hx-research .hx-head')")); i++) await delay(100);
    await page.js("document.querySelector('.hx-research .hx-head').click();true");
    for (let i = 0; i < 50 && !(await page.js(`!!document.querySelector('.research-card[data-workflow-id="${workflowId}"] .research-steps')`)); i++) await delay(100);
    // Open every assignment, so the screenshot shows the drafts as the person would read them.
    await page.js("document.querySelectorAll('.research-card details.research-steps').forEach(d => { d.open = true; });true"); await delay(300);
    uiEvidence = await page.js(`(() => {
      const card = document.querySelector('.research-card[data-workflow-id="${workflowId}"]');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      const drafts = [...card.querySelectorAll('.research-steps .research-draft')];
      // The card draws each draft as Markdown and keeps its source; both are checked.
      return { width: r.width, height: r.height, drafts: drafts.map(d => d.dataset.markdown),
        rendered: drafts.every(d => d.children.length > 0 && !/^#{1,6} /m.test(d.innerText)) };
    })()`);
    assert(uiEvidence && uiEvidence.width > 0 && uiEvidence.height > 0, 'Research card is visible in the conversation');
    assert.deepEqual(uiEvidence.drafts, drafts.map(d => d.artifact.content), 'GUI shows the saved drafts exactly');
    assert.equal(uiEvidence.rendered, true, 'GUI draws the drafts as Markdown, not raw source');
    const shot = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, 'drafts.png'), Buffer.from(shot.data, 'base64'));
    assert.equal(after.state, 'completed', after.error || 'live model did not finish the workflow');
    assert(after.orders.every(o => o.state === 'completed'));
    assert(after.usage.requests <= maxRequests, 'all inference requests obey the declared run limit');
    assert.equal(after.usage.tokens_complete, true, 'successful workflow retains measured token usage');
    assert(rows.length <= maxRequests); assert.equal(unknownSpend, false);
  } catch (error) { failure = scrub(String(error.stack || error)); console.error(failure); }
  finally {
    try {
    await persistRows();
    if (deliveryLogError) failure ||= 'Delivery observation could not be persisted: ' + deliveryLogError;
    const engine = path.join(app, 'Contents/Resources/engine/integra-engine');
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: !failure, failure, measuredAt: new Date().toISOString(), app,
      engineSha256: hash(await fs.readFile(engine)), fixtureSha256: hash(fixtureBytes), scriptSha256: hash(scriptBytes), supportSha256,
      provider: providerName, model: selected.model, localModel, evidenceMode: selected.replay ? 'archived synthetic replies replayed byte-for-byte; no provider API called' : selected.agent ? 'agent-authored from inspected prompts; no provider API called' : 'provider response', definition, resumeBudget,
      before, after: after || record, snapshots, uiEvidence,
      upstreamRequests: selected.agent || selected.replay || selected.local ? 0 : rows.length,
      localInferenceRequests: selected.local ? (after || record)?.usage.requests : 0,
      adapterRequests: selected.agent || selected.replay ? rows.length : 0,
      usageEvidence: selected.agent || selected.replay ? 'Adapter-supplied synthetic token receipts used only to exercise persisted budget accounting; not tokenizer-measured usage or model spend.' : 'Provider-reported usage',
      knownTokens: selected.local ? (after || record)?.usage.input_tokens + (after || record)?.usage.output_tokens : knownTokens,
      configuredPeakUsd: selected.rates ? knownUsd : null,
      unknownSpend, prices: selected.rates, notesUnchanged, completedBeforeRestart: before?.orders.filter(o => o.state === 'completed').length,
      adaptiveDecisions: (after || record)?.decisions.filter(d => ['gather', 'validate'].includes(d.action)), reviewRequirements: fixture.review_requirements,
    }, null, 2));
    } finally { await cleanup(); }
  }
  if (failure) process.exitCode = 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
