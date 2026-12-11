#!/usr/bin/env node
'use strict';
/*
 * Apple Intelligence in Integra GUI, over CDP, with the engine from source.
 *
 *   node bench/gui_apple.js [--live] [--label <name>]
 *
 * By default the engine talks to a stand-in for Apple's helper (tests/fixtures/fake_apple.py); with
 * --live, to the real one (build/apple/integra-apple), which needs Apple Intelligence turned on.
 * No main provider key is set, so everything here is Apple Intelligence's alone. Checks: Settings →
 * AI has an Apple Intelligence section (the verifier is in System One), saying whether this Mac is ready, and
 * saves its choices; Goals knows Apple Intelligence as its model; an AI plan and a problem set come
 * from it, and the page never holds the set's key.
 * Screenshots go to bench/results/gui-apple-<label>/.
 */
const { execFileSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LIVE = process.argv.includes('--live');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : (LIVE ? 'live' : 'demo'); })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-apple-${LABEL}`);
const HELPER = LIVE ? path.join(HARNESS, 'build/apple/integra-apple') : path.join(HARNESS, 'tests/fixtures/fake_apple.py');
const MATERIAL = 'Enzymes are proteins that speed up chemical reactions without being used up. Pepsin works in the stomach, '
  + 'where the pH is about 2. Amylase in saliva starts breaking down starch in the mouth. The Michaelis constant Km is the '
  + 'substrate concentration at which the reaction rate is half of its maximum. A competitive inhibitor raises the apparent Km '
  + 'and leaves the maximum rate unchanged. Enzymes lose their shape, and their activity, when heated above about 40 degrees.';

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-apple-'));
  const vault = path.join(scratch, 'vault');
  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(vault); await fsp.mkdir(profile);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  const assistant = { provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash',
    verifier: 'rules', apple_goals: true, apple_build: false };
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'apple.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'a', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'a', keychain]);
  let app;
  try {
    app = await launch('apple', { openGoals: true, vault, profile, engine, keychain, out: OUT, env: { INTEGRA_APPLE_HELPER: HELPER, DEEPSEEK_API_KEY: '' } });
    const { js } = app.page;

    // --- Settings → AI ---------------------------------------------------------------------------
    await js("document.getElementById('settings').click()");
    await app.until("!!document.querySelector('.settings-menu [data-section=\"ai\"]')");
    await js("document.querySelector('.settings-menu [data-section=\"ai\"]').click()");
    const shown = await app.until("!!document.querySelector('.assistant-settings .assistant-apple')", 10000);
    // The verifier lives in Settings → System One now; Apple Intelligence follows the AI service.
    const placed = await js("(() => { const f = document.querySelector('.assistant-settings'); return !f.querySelector('.assistant-verifier') && !!f.querySelector('.ai-service') && !!f.querySelector('.assistant-apple'); })()");
    check('Settings → AI has an Apple Intelligence section, and the verifier is not on this page', shown && placed);
    await app.until("document.querySelector('.apple-status').textContent !== 'Checking this Mac…'", 30000);
    const status = await js("document.querySelector('.apple-status').textContent");
    check('it says whether this Mac is ready', LIVE ? status.length > 0 : status === 'Ready on this Mac.', status);
    await js("document.querySelector('.assistant-apple').scrollIntoView({ block: 'center' })");
    await app.shot('01-settings-ai');
    const boxes = await js("[...document.querySelectorAll('.apple-choice input')].map((b) => b.checked)");
    check('its choices show what is saved', JSON.stringify(boxes) === '[true,false]', JSON.stringify(boxes));
    await js("(() => { document.querySelectorAll('.apple-choice input')[1].click(); document.querySelector('.settings-save').click(); return true; })()");
    await app.until("document.querySelector('.assistant-settings [role=status]')?.textContent === 'Saved'", 10000);
    const saved = JSON.parse(await fsp.readFile(path.join(profile, 'state.json'), 'utf8')).prefs.assistant;
    check('Save keeps both choices, and the rest as it was', saved.apple_goals === true && saved.apple_build === true && saved.model === 'deepseek-flash');
    await js("document.querySelector('.settings-dialog')?.close(); true");

    // --- Goals ------------------------------------------------------------------------------------
    const ai = await js('window.integra.goals.available()');
    check('Goals knows Apple Intelligence as its model, with no provider key', ai.ok && ai.model === 'Apple Intelligence (on this computer)', JSON.stringify(ai));
    const started = Date.now();
    const plan = await js(`window.integra.goals.plan({ request: 'Understand how enzymes work', horizon: 30, problemSets: true,
      sources: [{ kind: 'text', name: 'Enzymes', text: ${JSON.stringify(MATERIAL)} }] }).then((p) => p, (e) => ({ error: e.message }))`);
    const goals = [];
    const walk = (ns) => (ns || []).forEach((n) => { goals.push(n); walk(n.children); });
    walk(plan.children);
    check('an AI plan comes from Apple Intelligence', !plan.error && plan.mode === 'ai' && goals.length >= 4,
      plan.error || `“${plan.title}”: ${plan.children.length} branches, ${goals.length} goals, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    const setGoal = goals.find((g) => g.kind === 'problems');
    check('with material given, it includes a problem set', Boolean(setGoal), setGoal?.title);
    if (setGoal) {
      const t = Date.now();
      const after = await js(`window.integra.goals.problems(${JSON.stringify(plan.id)}, ${JSON.stringify(setGoal.id)}, { count: 4 }).then((p) => p, (e) => ({ error: e.message }))`);
      const found = [];
      const walk2 = (ns) => (ns || []).forEach((n) => { found.push(n); walk2(n.children); });
      walk2(after.children);
      const set = found.find((g) => g.id === setGoal.id)?.set;
      check('a problem set is written from the material', !after.error && set?.problems.length >= 1,
        after.error || `${set.problems.length} questions in ${((Date.now() - t) / 1000).toFixed(1)} s: ${set.problems.map((p) => p.prompt.slice(0, 60)).join(' | ')}`);
      check('the page never holds its key', set && set.problems.every((p) => !('answer' in p)));
    }
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', shiftKey: true, bubbles: true })); true");
    await delay(300);
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', shiftKey: true, bubbles: true })); true");
    await app.until("document.querySelectorAll('.gh-card:not(.gh-new)').length >= 1", 5000);
    await js("document.querySelector('.gh-card:not(.gh-new)')?.click(); true");
    await delay(800);
    await app.shot('02-apple-plan');
    const errors = app.errors();
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    app?.page?.close(); app?.main?.close();
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-apple-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
