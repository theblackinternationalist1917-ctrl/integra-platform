#!/usr/bin/env node
'use strict';
/*
 * A curriculum written by a real model, in the real app, kept for reading.
 *
 *   ANTHROPIC_API_KEY=… node bench/gui_course_live.js [--model claude-opus-5-5] [--material file.md|.txt] [--request "…"] [--units 3] [--label name]
 *   DEEPSEEK_API_KEY=…  node bench/gui_course_live.js --provider deepseek
 *
 * Throwaway vault, profile and keychain, as every bench. The course is written through the app's own
 * writer (courses:write: outline, units, Integra's checks and corrections, quotes, key review), then
 * its page and the first lesson are shown step by step. Saved to bench/results/gui-course-live-<label>/:
 * course.json (what was written, keys included), progress.txt (every message, with times), and
 * screenshots. Read course.json: the checks prove the course plays and its figure keys are right;
 * only reading it says whether it teaches well.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const arg = (name, fallback = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const PROVIDERS = {
  anthropic: { provider: 'openai-compatible', base_url: 'https://api.anthropic.com/v1', key_env: 'ANTHROPIC_API_KEY', model: 'claude-opus-5-5', verifier: 'rules' },
  deepseek: { provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash', verifier: 'rules' },
};
const PROVIDER = arg('--provider', 'anthropic');
const ASSISTANT = { ...PROVIDERS[PROVIDER], ...(arg('--model') ? { model: arg('--model') } : {}) };
const LABEL = arg('--label', ASSISTANT.model);
const OUT = path.join(HARNESS, 'bench', 'results', `gui-course-live-${LABEL}`);
const MATERIAL = arg('--material');
const REQUEST = arg('--request', MATERIAL ? `A course on ${path.basename(MATERIAL).replace(/\.[^.]+$/, '')}` : 'Supply and demand: how prices form, shifts versus movements, and elasticity');

(async () => {
  if (!PROVIDERS[PROVIDER]) throw new Error(`--provider is one of ${Object.keys(PROVIDERS).join(', ')}`);
  if (!process.env[ASSISTANT.key_env]) throw new Error(`Set ${ASSISTANT.key_env} in the environment`);
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-course-live-'));
  const vault = path.join(scratch, 'vault');
  const profile = path.join(scratch, 'profile');
  for (const d of [vault, profile]) await fsp.mkdir(d, { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: ASSISTANT } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'live.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'l', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'l', keychain]);
  const log = [];
  const t0 = Date.now();
  const note = (line) => { const row = `${((Date.now() - t0) / 1000).toFixed(1).padStart(7)} s  ${line}`; log.push(row); console.log(row); };
  let app;
  try {
    app = await launch('writer', { openGoals: true, vault, profile, engine, keychain, out: OUT, demo: false });
    const { js, send } = app.page;
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
    const sources = MATERIAL ? [{ kind: 'text', name: path.basename(MATERIAL).replace(/\.[^.]+$/, ''), text: fs.readFileSync(MATERIAL, 'utf8') }] : [];
    note(`writing “${REQUEST}” with ${ASSISTANT.model}${MATERIAL ? ` from ${path.basename(MATERIAL)}` : ''}`);
    await js(`window.__said = []; window.integra.goals.onProgress((t) => window.__said.push([Date.now(), t])); true`);
    const job = js(`window.integra.courses.write(${JSON.stringify({ request: REQUEST, sources, level: arg('--level', 'intro'), units: Number(arg('--units', 3)) })})
      .then((c) => ({ ok: true, c }), (e) => ({ ok: false, error: String(e.message || e) }))`);
    let seen = 0;
    const timer = setInterval(async () => {
      try { const said = await js('window.__said'); for (const [, t] of said.slice(seen)) note(t); seen = said.length; } catch { /* busy */ }
    }, 1000);
    const result = await job;
    clearInterval(timer);
    if (!result.ok) throw new Error(result.error);
    note(`written: ${result.c.title} — ${result.c.units} units, ${result.c.items} items`);
    const file = path.join(profile, 'goals', 'courses', `${result.c.id}.json`);
    await fsp.copyFile(file, path.join(OUT, 'course.json'));
    const course = JSON.parse(await fsp.readFile(file, 'utf8'));
    for (const n of course.notes || []) note(`note: ${n}`);

    await app.clickText('.gv-tab', 'Plans');
    await app.until("!!document.querySelector('.cs-card')", 5000);
    await js(`[...document.querySelectorAll('.cs-card')].find((c) => c.textContent.includes(${JSON.stringify(course.title)}))?.click(), true`);
    await app.until("!!document.querySelector('.ch-title')", 5000);
    await app.shot('01-course-page');
    await js("document.querySelector('.ch-go').click(), true");
    await app.until("!!document.querySelector('.cl:not([hidden]) .cl-title')", 5000);
    const steps = course.units[0].items[0].steps.length;
    for (let i = 0; i < steps; i++) {
      await delay(600);
      await app.shot(`02-lesson-step-${i + 1}`);
      const go = await js("(() => { const b = [...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop(); if (b && !b.disabled) { b.click(); return true; } return false; })()");
      if (!go) {
        // A check holds the button: answer it with anything, then show the answer, so every step is seen.
        await js(`(() => { const c = document.querySelector('.cl:not([hidden]) .cq-choice'); if (c) c.click(); const i = document.querySelector('.cl:not([hidden]) .cq-input'); if (i) { i.value = '0'; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
        await js("[...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop().click(), true");
        await app.until("!!document.querySelector('.cl:not([hidden]) .cq-feedback')", 5000);
        await js("(() => { const l = document.querySelector('.cl:not([hidden]) .cq-feedback .g-link'); if (l) l.click(); return true; })()");
        await delay(300);
        await app.shot(`02-lesson-step-${i + 1}-answered`);
        await js("[...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop().click(), true");
      }
    }
    const errors = app.errors();
    note(errors.length ? `renderer errors: ${errors.slice(0, 3).join(' | ')}` : 'no renderer errors');
  } catch (e) {
    note(`FAILED: ${e.message}`);
    process.exitCode = 1;
  } finally {
    app?.page?.close(); app?.main?.close();
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.writeFile(path.join(OUT, 'progress.txt'), log.join('\n') + '\n');
    console.log(`\nsaved to ${path.relative(HARNESS, OUT)}`);
  }
})();
