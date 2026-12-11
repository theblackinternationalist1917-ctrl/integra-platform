#!/usr/bin/env node
'use strict';
/*
 * The installed Integra.app with Apple Intelligence doing Goals and Auto, on the real on-device
 * model, the way a person uses them. Needs Apple Intelligence turned on, and Integra quit.
 *
 *   node bench/gui_apple_installed.js [--label <name>] [--only goals|auto]
 *
 * Runs ~/Applications/Integra.app itself (its bundled engine and helper) on a throwaway profile,
 * vault and keychain, with Apple Intelligence on for Goals and Auto and no provider key at all.
 *   Goals: Settings → AI says this Mac is ready; Goals names Apple Intelligence as its model; a plan
 *     from material, and a problem set from it, are written and shown.
 *   Auto: the launcher's Auto names Apple Intelligence as the builder, its provider settings show it
 *     on, Continue with no key keeps it, and it builds a vault into a chosen folder and opens it.
 * Screenshots go to bench/results/gui-apple-installed-<label>/.
 */
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay } = require('./gui_cdp');

const APP = path.join(os.homedir(), 'Applications/Integra.app');
const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'live'; })();
const ONLY = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1] : null; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-apple-installed-${LABEL}`);
const MATERIAL = require('fs').readFileSync(path.join(HARNESS, 'bench', 'apple_live.py'), 'utf8').split('MATERIAL = """')[1].split('"""')[0];

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const walk = (nodes, out = []) => { (nodes || []).forEach((n) => { out.push(n); walk(n.children, out); }); return out; };

/** The installed app on `profile`, with `args`; its main process and first page matching `page`. */
async function open(profile, keychain, args, page) {
  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(path.join(APP, 'Contents/MacOS/Integra'), [...args, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--inspect=${inspect}`],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain, DEEPSEEK_API_KEY: '' } });
  const app = { child, port, output: '' };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let target; let main;
  for (let n = 0; n < 200 && !(target && main); n++) {
    await delay(100);
    try { target = target || (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes(page)); } catch { /* launching */ }
    try { main = main || (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ }
  }
  if (!target || !main) throw new Error(`the installed app never showed ${page}`);
  app.main = await session(main.webSocketDebuggerUrl);
  app.page = await session(target.webSocketDebuggerUrl);
  app.until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 200) { if (await app.page.js(expression)) return true; await delay(200); } return false; };
  // A page may have closed by the time it is photographed (the launcher, once its vault opens).
  app.shot = async (file) => {
    await delay(400);
    try { const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }, 10000); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); }
    catch (e) { console.log(`   (no ${file} screenshot: ${e.message})`); }
  };
  app.close = () => { app.page?.close(); app.main?.close(); try { process.kill(-child.pid); } catch { /* gone */ } };
  return app;
}

(async () => {
  if (spawnSync('/usr/bin/pgrep', ['-f', `${APP}/Contents/MacOS/`]).status === 0) { console.error('Quit Integra first.'); process.exit(2); }
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-apple-installed-'));
  const [vault, profile, places] = ['vault', 'profile', 'places'].map((d) => path.join(scratch, d));
  for (const d of [vault, profile, places]) await fsp.mkdir(d);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: {
    provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash',
    verifier: 'rules', apple_goals: true, apple_build: true } } }));
  const keychain = path.join(scratch, 'apple.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'a', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'a', keychain]);
  let app;
  try {
    // --- Goals, in a vault window ----------------------------------------------------------------
    let errorsA = [];
    let t = Date.now();
    if (ONLY !== 'auto') {
    app = await open(profile, keychain, ['--vault', vault, '--open', 'Welcome.md'], 'index.html');
    const { js } = app.page;
    await app.until("!!document.querySelector('.cm-content')", 20000);
    await app.page.send('Page.enable');
    await js("document.getElementById('settings').click()");
    await app.until("!!document.querySelector('.settings-menu [data-section=\"ai\"]')");
    await js("document.querySelector('.settings-menu [data-section=\"ai\"]').click()");
    await app.until("document.querySelector('.apple-status') && document.querySelector('.apple-status').textContent !== 'Checking this Mac…'", 40000);
    const status = await js("document.querySelector('.apple-status')?.textContent");
    check('Settings → AI: the installed app finds Apple Intelligence ready', status === 'Ready on this Mac.', status);
    await js("document.querySelector('.assistant-apple').scrollIntoView({ block: 'center' })");
    await app.shot('01-settings');
    await js("document.querySelector('.settings-dialog')?.close(); true");
    const ai = await js('window.integra.goals.available()');
    check('Goals names Apple Intelligence as its model, with no provider key', ai.model === 'Apple Intelligence (on this Mac)', JSON.stringify(ai));
    t = Date.now();
    const plan = await js(`window.integra.goals.plan({ request: 'Understand how enzymes work well enough to pass my biology exam', horizon: 28, problemSets: true,
      sources: [{ kind: 'text', name: 'Enzymes', text: ${JSON.stringify(MATERIAL)} }] }).then((p) => p, (e) => ({ error: e.message }))`);
    const goals = walk(plan.children);
    check('an AI plan is written on this Mac', !plan.error && goals.length >= 6 && goals.some((g) => g.kind === 'problems'),
      plan.error || `“${plan.title}”: ${plan.children.length} parts, ${goals.length} goals, in ${Math.round((Date.now() - t) / 1000)} s`);
    const setGoal = goals.find((g) => g.kind === 'problems');
    if (setGoal) {
      t = Date.now();
      const after = await js(`window.integra.goals.problems(${JSON.stringify(plan.id)}, ${JSON.stringify(setGoal.id)}, { count: 4 }).then((p) => p, (e) => ({ error: e.message }))`);
      const set = walk(after.children).find((g) => g.id === setGoal.id)?.set;
      check('a problem set is written from the material, its key kept from the page', !after.error && set?.problems.length >= 1 && set.problems.every((p) => !('answer' in p)),
        after.error || `${set.problems.length} questions in ${Math.round((Date.now() - t) / 1000)} s: ${set.problems.map((p) => p.prompt.slice(0, 50)).join(' | ')}`);
    }
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', shiftKey: true, bubbles: true })); true");
    await app.until("document.querySelectorAll('.gh-card:not(.gh-new)').length >= 1", 5000);
    await js("document.querySelector('.gh-card:not(.gh-new)')?.click(); true");
    await delay(1200);
    await app.shot('02-plan');
    errorsA = app.output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
    app.close(); app = null;
    await delay(1500);
    }
    if (ONLY === 'goals') throw Object.assign(new Error('done'), { done: true });

    // --- Auto, from the launcher ------------------------------------------------------------------
    app = await open(profile, keychain, [], 'launch.html');
    await app.main.js(`(() => { const { dialog } = process.mainModule.require('electron');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(places)}] }); return true; })()`);
    const L = app.page.js;
    await app.until("!!document.getElementById('auto')", 15000);
    await L("document.getElementById('auto').click()");
    // A provider is already saved, so Auto goes straight to the prompt, naming who will build.
    const named = await app.until("document.getElementById('prompt-provider').textContent === 'Apple Intelligence · this Mac'", 40000);
    check('with no provider key, Auto names Apple Intelligence as the builder', named, await L("document.getElementById('prompt-provider').textContent"));
    await app.shot('03-auto-prompt');
    await L("document.getElementById('prompt-settings').click()");
    const ready = await app.until("document.querySelector('.apple-status') && document.querySelector('.apple-status').textContent === 'Ready on this Mac.'", 40000);
    const ticked = await L("document.querySelectorAll('.launch-auto .apple-choice input')[1]?.checked");
    check('its provider settings show Apple Intelligence ready, on for Auto', ready && ticked === true, await L("document.querySelector('.apple-status')?.textContent"));
    await L("document.querySelector('.launch-auto .apple-choice input') && document.querySelector('#setup-page .assistant-apple')?.scrollIntoView({ block: 'center' })");
    await app.shot('04-auto-settings');
    await L("document.getElementById('setup-next').click()");
    const back = await app.until("document.getElementById('prompt-provider').textContent === 'Apple Intelligence · this Mac' && !document.getElementById('setup-status').textContent", 15000);
    check('Continue, with no key, returns to the prompt still naming Apple Intelligence', back, await L("document.getElementById('prompt-provider').textContent + ' | ' + document.getElementById('setup-status').textContent"));
    await L("document.getElementById('auto-place').click()");
    await app.until(`document.getElementById('auto-where').title === ${JSON.stringify(places)}`, 5000);
    await L(`(() => { const n = document.getElementById('auto-name'); n.value = 'Biology revision'; n.dispatchEvent(new Event('input', { bubbles: true }));
      const p = document.getElementById('auto-purpose'); p.value = 'Revising for my biology exam: enzymes, digestion and cell respiration'; p.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.shot('05-auto-ready');
    t = Date.now();
    await L("document.getElementById('prompt-send').click()");
    await delay(20000);
    await app.shot('06-auto-building');
    const built = path.join(places, 'Biology revision');
    let files = [];
    for (let n = 0; n < 180; n++) {                          // up to six minutes on this Mac
      files = fs.existsSync(built) ? fs.readdirSync(built, { recursive: true }).filter((f) => f.endsWith('.md')) : [];
      if (files.includes('Start here.md')) break;              // the launcher closes as the vault opens: files first
      const failed = await L("document.getElementById('build-status')?.textContent || ''").catch(() => '');
      if (failed) { check('Auto builds the vault on this Mac', false, failed); break; }
      await delay(2000);
    }
    if (files.includes('Start here.md')) {
      // Apple Intelligence lays out structure only: 3 to 5 folders of 3 subfolders, and a map of them.
      const dirs = (p) => fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      const tops = dirs(built);
      const shape = tops.map((d) => dirs(path.join(built, d)).length);
      check('Auto lays out the vault on this Mac, in the standard shape', tops.length >= 3 && tops.length <= 5 && shape.every((n) => n === 3),
        `${tops.map((d, i) => `${d} (${shape[i]})`).join(', ')} in ${Math.round((Date.now() - t) / 1000)} s`);
      const start = fs.readFileSync(path.join(built, 'Start here.md'), 'utf8');
      const notes = files.filter((f) => f !== 'Start here.md');
      // One or two in each: a title that stays a sentence after its one rewrite is dropped, not kept.
      const perSub = tops.flatMap((d) => dirs(path.join(built, d)).map((sub) => notes.filter((f) => path.dirname(f) === path.join(d, sub)).length));
      check('one or two empty titled notes in each subfolder, all linked from the start page', perSub.every((n) => n >= 1 && n <= 2)
        && notes.every((f) => /^# .+\n?$/.test(fs.readFileSync(path.join(built, f), 'utf8'))) && notes.every((f) => start.includes(`[[${path.basename(f, '.md')}]]`))
        && tops.every((d) => start.includes(`## ${d}`)), `${notes.length} notes: ${notes.slice(0, 4).map((f) => path.basename(f, '.md')).join(', ')}…`);
    }
    let opened = null;
    for (let n = 0; n < 30 && !opened; n++) {
      await delay(1000);
      try { opened = (await (await fetch(`http://127.0.0.1:${app.port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* opening */ }
    }
    check('the built vault opens', Boolean(opened));
    if (opened) {
      const view = await session(opened.webSocketDebuggerUrl);
      await delay(2500);
      const { data } = await view.send('Page.captureScreenshot', { format: 'png' });
      await fsp.writeFile(path.join(OUT, '07-built-vault.png'), Buffer.from(data, 'base64'));
      view.close();
    }
    const errorsB = app.output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
    check('no renderer errors or warnings', !errorsA.length && !errorsB.length, [...errorsA, ...errorsB].slice(0, 3).join(' | '));
  } catch (e) {
    if (!e.done) check('run completed', false, e.message);
  } finally {
    app?.close();
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-apple-installed-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
