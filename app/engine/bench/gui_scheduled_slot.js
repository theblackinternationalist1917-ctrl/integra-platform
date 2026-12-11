#!/usr/bin/env node
'use strict';
/*
 * Increment 7's packaged proof, the half W11.17 could not cover: **the app's own scheduler drives
 * one ledger slot, and a second fire in the same hour is deduplicated rather than run again.**
 *
 *   node bench/gui_scheduled_slot.js                       # the checkout, the source engine
 *   node bench/gui_scheduled_slot.js --app <bundle binary>  # a packaged/installed Integra.app
 *
 * The claim is measured twice, at two different seams, because either one alone can be green for
 * the wrong reason:
 *
 *   1. The **provider** is a localhost fixture that records every completion request it answers.
 *      A deduplicated slot must produce exactly **one** request however many times the schedule
 *      fires — a count read off the app's own task store could not tell a skipped turn from a turn
 *      whose answer was thrown away.
 *   2. The **ledger's own store** — the engine writes it, not the app — must hold exactly one run
 *      for `task:<id>`. The root is the engine's own (`~/Library/Application Support/Integra/
 *      recurring`), because the app hands its engine a *filtered* environment: `INTEGRA_RECURRING_DIR`
 *      set on the app never reaches it (measured 2026-10-24 — this bench's first two runs looked in
 *      the scratch directory it named and found nothing, while the record sat in the app's own store).
 *
 * The negative control is the installed 0.1.9 app, whose engine predates `recurring.*`: the ledger
 * answers `unavailable`, the app runs the task undeduplicated as it is designed to, and the
 * one-request assertion goes red. Run both and compare, rather than trusting one green run.
 *
 * A one-minute schedule is used deliberately: the scheduler ticks every 20 s, so two fires arrive
 * inside ~3 minutes, both inside one clock hour — the slot the ledger keys on.
 */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { launch } = require('./gui_cdp');

const ROOT = path.resolve(__dirname, '..');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const argOf = (name) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : null; };

(async () => {
  const appBinary = argOf('--app');
  const out = path.join(ROOT, 'ops/probes/2026-10-24-scheduled-slot', appBinary ? 'packaged' : 'source');
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-slot-'));
  const profile = path.join(scratch, 'profile');
  const vault = path.join(scratch, 'vault');
  const ledgerDir = path.join(scratch, 'ledger');
  for (const p of [profile, vault]) await fs.mkdir(p);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Fixture vault\n');

  const engine = appBinary
    ? path.join(path.dirname(appBinary), '..', 'Resources/engine/integra-engine')
    : path.join(ROOT, '.venv/bin/python');
  const requests = [];
  let app = null;
  const proxy = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const bytes of req) raw += bytes;
      const body = JSON.parse(raw || '{}');
      requests.push({ model: body.model, messages: body.messages });
      const text = 'Ready.';
      const usage = { prompt_tokens: 20, completion_tokens: 5 };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ model: 'slot-fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'slot-fixture', choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage }));
      }
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  const result = { app: appBinary || 'checkout', engine, checks: [], requests: 0, ledger: null, failure: null };

  // The slot is the clock hour, and a one-minute schedule is used so two fires arrive quickly. A
  // pair that straddles an hour boundary is two slots, not one, so the run starts clear of the edge
  // rather than reporting the boundary as a defect.
  const into = (Date.now() / 1000) % 3600;
  if (into > 3600 - 120) { await new Promise((resolve) => setTimeout(resolve, Math.ceil((3600 - into + 5) * 1000))); }

  try {
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${proxy.address().port}/v1`;
    await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ prefs: { assistant: {
      provider: 'openai-compatible', base_url: base, model: 'slot-fixture', key_env: 'SLOT_FIXTURE_KEY',
      timeout: 20, verifier: 'rules' } } }));
    await fs.writeFile(path.join(scratch, 'runtime.toml'), '[runtime]\nverifier="rules"\n');

    app = await launch('scheduled-slot', {
      vault, profile, out, demo: false, appPath: GUI,
      executable: appBinary || null,
      engine: appBinary ? engine : path.join(ROOT, 'dist/runtime-20261024/integra-engine/integra-engine'),
      env: { SLOT_FIXTURE_KEY: 'fixture-only', TYPESAFE_API_KEY: '', EXPAND_API_KEY: '',
        INTEGRA_RECURRING_DIR: ledgerDir, INTEGRA_RUNTIME_CONFIG: path.join(scratch, 'runtime.toml') },
    });

    const task = await app.page.js(`window.integra.tasks.save({ name: 'Slot fixture', prompt: 'Reply Ready.', schedule: '* * * * *', saveTo: '', enabled: true })`);
    assert.ok(task && task.id, 'the task was saved');
    result.task = task.id;
    await app.page.js('window.events=[];window.integra.assistant.onEvent(e=>window.events.push({type:e.type,status:e.status,message:e.message}));true');
    result.checks.push({ check: 'task saved and enabled', ok: true, detail: `task:${task.id}` });

    // First fire: the schedule admits the slot, the turn runs, the run is settled.
    const first = await app.until(`(async()=>{const t=(await window.integra.tasks.list()).find(x=>x.id===${JSON.stringify(task.id)});return !!t && !!t.lastStatus})()`, 150000);
    assert.ok(first, 'the first scheduled fire recorded a status');
    const after = await app.page.js(`(async()=>{const t=(await window.integra.tasks.list()).find(x=>x.id===${JSON.stringify(task.id)});return {status:t.lastStatus,dueAt:t.dueAt}})()`);
    result.checks.push({ check: 'the first scheduled fire ran the task', ok: /completed/.test(after.status), detail: after.status });
    assert.match(after.status, /completed/, `the first fire should have run the task; status was ${after.status}`);

    // Second fire, same clock hour: the ledger answers `unchanged`, so the app records the skip.
    const second = await app.until(`(async()=>{const t=(await window.integra.tasks.list()).find(x=>x.id===${JSON.stringify(task.id)});return !!t && /^not run/.test(String(t.lastStatus||''))})()`, 150000);
    const final = await app.page.js(`(async()=>{const t=(await window.integra.tasks.list()).find(x=>x.id===${JSON.stringify(task.id)});return t.lastStatus})()`);
    result.checks.push({ check: 'the second fire in the same hour was withheld by the ledger', ok: Boolean(second), detail: final });
    result.requests = requests.length;
    result.checks.push({ check: 'one provider request for two fires', ok: requests.length === 1, detail: `${requests.length} completion request(s)` });

    // The ledger's store as the engine resolves it: the host filters its own environment, so the
    // scratch override below is only a wish. Read where the engine actually writes, and remove this
    // run's own record afterwards — a fixture definition has no business in the owner's store.
    const storeDir = path.join(os.homedir(), 'Library/Application Support/Integra/recurring');
    const files = (await fs.readdir(storeDir).catch(() => [])).filter((f) => f.includes(`-${task.id}-`) || f.includes(task.id));
    const records = [];
    for (const f of files) {
      const body = JSON.parse(await fs.readFile(path.join(storeDir, f), 'utf8'));
      if (JSON.stringify(body).includes(`task:${task.id}`)) records.push({ file: path.join(storeDir, f), body });
    }
    const runs = records.flatMap((r) => Object.values(r.body.runs || {}));
    result.ledger = { store: storeDir, files: files.length, records: records.length, runs: runs.map((r) => ({ state: r.state, reason: r.reason, attempts: r.attempts, outputs: r.outputs })) };
    result.checks.push({ check: 'the ledger holds exactly one run for the task', ok: runs.length === 1, detail: `${runs.length} run(s) in ${storeDir}` });
    assert.equal(runs.length, 1, `the ledger holds ${runs.length} runs for task:${task.id}`);
    assert.equal(runs[0].state, 'completed');
    result.checks.push({ check: 'the run is settled completed', ok: runs[0].state === 'completed', detail: `slot ${JSON.stringify(Object.keys(records[0].body.runs))} outputs ${JSON.stringify(runs[0].outputs || [])}` });
    await fs.rm(records[0].file, { force: true });
    result.ledger.removed = records[0].file;

    assert.equal(second, true, `the second fire was not withheld; the task last read ${final}`);
    assert.equal(requests.length, 1, `${requests.length} provider requests for two fires`);
    result.checks.push({ check: 'no renderer error or warning', ok: app.errors().length === 0, detail: app.errors().join(' | ') });
    assert.deepEqual(app.errors(), []);
    result.passed = true;
  } catch (error) {
    result.failure = error.message;
    result.passed = false;
    try { result.events = app ? await app.page.js('window.events || []') : []; } catch { result.events = []; }
  } finally {
    try { if (app) { app.page.close(); app.main.close(); } } catch { /* closed */ }
    const child = app && app.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 5000);
      try { await exited; } finally { clearTimeout(timer); }
    }
    if (app) await fs.writeFile(path.join(out, 'app.log'), app.output).catch(() => {});
    proxy.close();
    result.requests = requests.length;
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
    for (const c of result.checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check} — ${c.detail}`);
    if (result.failure) console.log(`FAIL ${result.failure}`);
    console.log(`${result.passed ? 'PASS' : 'FAIL'} ${result.app} requests=${result.requests} ledger=${JSON.stringify(result.ledger)}`);
    process.exitCode = result.passed ? 0 : 1;
  }
})();
