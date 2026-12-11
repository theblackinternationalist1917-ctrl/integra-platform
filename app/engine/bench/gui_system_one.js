#!/usr/bin/env node
'use strict';
/*
 * Settings → System One and Expand behind fetch_url, live: the real app, the source engine, DeepSeek
 * writing, Expand (or the built-in reader) reading real pages.
 *
 *   with_keys.py node bench/gui_system_one.js [--label <name>]     # EXPAND_API_KEY in the environment too
 *
 * The page: the verifier left the AI page for System One, with Web pages and Search beside it, and
 * Save writes web_reader. The assistant: the same questions about two public pages, read by Expand
 * and then by the built-in reader, each answer checked for the fact the page holds. Keys come from
 * the environment only (never printed or saved); a throwaway vault, profile and keychain.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : new Date().toISOString().slice(0, 10); })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-system-one-${LABEL}`);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const QUESTIONS = [
  ['linear-saml', 'Look at https://linear.app/pricing — which Linear plans include SAML single sign-on?', (a) => /enterprise/i.test(a)],
  ['stripe-retries', 'According to https://docs.stripe.com/webhooks, for how long does Stripe keep retrying failed webhook deliveries in live mode?', (a) => /(three|3)\s*days/i.test(a)],
];

(async () => {
  if (!process.env.DEEPSEEK_API_KEY || !process.env.EXPAND_API_KEY) throw new Error('Needs DEEPSEEK_API_KEY and EXPAND_API_KEY in the environment');
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-system-one-'));
  const vault = path.join(scratch, 'Research'), profile = path.join(scratch, 'profile');
  for (const dir of [vault, profile]) await fsp.mkdir(dir);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nNotes on software tools.\n');
  const assistant = { provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash', verifier: 'auto' };
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'system-one.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'a', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'a', keychain]);
  const prefs = () => JSON.parse(fs.readFileSync(path.join(profile, 'state.json'), 'utf8')).prefs.assistant;
  let app;
  try {
    app = await launch('system-one', { vault, profile, engine, keychain, out: OUT, demo: false });
    const { js } = app.page;
    const open = async (section) => {
      if (!await js("!!document.querySelector('.settings-dialog[open]')")) await js("document.getElementById('settings').click()");
      if (!await js("!!document.querySelector('.settings-menu')")) await js("document.querySelector('.settings-dialog [aria-label=\"Back to Settings\"]').click()");
      await app.until("!!document.querySelector('.settings-menu')");
      await js(`document.querySelector('.settings-menu [data-section="${section}"]').click()`);
      await delay(1200);
    };
    const close = () => js("document.querySelector('.settings-dialog')?.close(); true");

    // --- the page
    await open('ai');
    const aiText = await js("document.querySelector('.settings-scroll').innerText");
    check('the AI page no longer holds the verifier', !/Checked by|Answer checking/.test(aiText));
    await open('systemOne');
    const legends = await js("[...document.querySelectorAll('.system-one legend')].map((l) => l.textContent)");
    check('System One holds answer checking, web pages and search', JSON.stringify(legends) === JSON.stringify(['Answer checking', 'Web pages', 'Search']), legends.join(', '));
    const rows = await js("[...document.querySelectorAll('.system-one .setting-row, .system-one .key-row')].filter((r) => !r.hidden).map((r) => r.innerText.replace(/\\s+/g, ' ').trim())");
    check('the Expand key is asked for while Expand is the reader', rows.some((r) => r.startsWith('Expand key')), rows.join(' | '));
    await app.shot('system-one');
    const pick = (value) => js(`(() => { const s = [...document.querySelectorAll('.system-one-web select')][0]; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); return true; })()`);
    const save = async () => { await js("document.querySelector('.system-one .settings-save').click()"); await delay(50); await app.until("document.querySelector('.system-one [role=status]').textContent === 'Saved'", 15000); };
    await pick('builtin'); await delay(200);
    check('the key row hides with the built-in reader', await js("[...document.querySelectorAll('.system-one .key-row')].find((r) => r.innerText.startsWith('Expand key')).hidden"));
    await save();
    check('Save writes web_reader', prefs().web_reader === 'builtin' && prefs().verifier === 'auto' && prefs().model === 'deepseek-flash', JSON.stringify({ web_reader: prefs().web_reader, verifier: prefs().verifier }));
    await pick('auto'); await save();
    check('and back to Expand', prefs().web_reader === 'auto');
    await close();

    // --- the assistant, live
    async function ask(id, message) {
      await js(`(() => { window.__events = window.__events || []; if (!window.__listening) { window.integra.assistant.onEvent((e) => window.__events.push(e)); window.__listening = true; } window.__events = []; return true; })()`);
      await js("document.querySelector('#prompt').focus()"); await delay(500);
      await js(`(() => { const p = document.querySelector('#prompt'); p.value = ${JSON.stringify(message)}; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
      const started = Date.now();
      for (let n = 0; n < 2400 && !(await js("window.__events.some((e) => e.type === 'done')")); n++) {
        await delay(100);
        await js("[...document.querySelectorAll('button')].filter((x) => x.textContent === 'Approve once').forEach((x) => x.click()); true");
      }
      const events = await js('window.__events');
      const fetched = events.filter((e) => e.type === 'tool' && e.name === 'fetch_url' && e.status === 'finished');
      const fetchArgs = events.filter((e) => e.type === 'tool' && e.name === 'fetch_url' && e.status === 'started').map((e) => e.arguments);
      const answer = events.filter((e) => e.type === 'answer').pop();
      return { id, seconds: Math.round((Date.now() - started) / 100) / 10, read_by: fetched.map((e) => e.read_by || e.error), snapshot: fetched.map((e) => e.snapshot).filter(Boolean),
        looking_for: fetchArgs.map((a) => a?.looking_for || null), answer: answer?.text || '', supported: answer?.supported ?? null,
        tokens: events.filter((e) => e.type === 'accounting' && e.source === 'reasoning').reduce((n, e) => n + (e.input_tokens || 0), 0),
        errors: events.filter((e) => e.type === 'error').map((e) => e.message) };
    }
    // The native "Allow this assistant action?" box: the person approves reading the page.
    await app.answer({ response: 1 });
    const runs = [];
    for (const reader of ['auto', 'builtin']) {
      if (reader === 'builtin') { await open('systemOne'); await pick('builtin'); await save(); await close(); }
      for (const [id, message, right] of QUESTIONS) {
        await js("document.getElementById('assistant-new').click(); true"); await delay(800);
        // Web pages are read in General mode; the Vault assistant reads only notes.
        await js("(() => { const s = document.querySelector('.assistant-controls select'); s.value = 'sandbox'; s.dispatchEvent(new Event('change')); return true; })()");
        const run = { reader, ...(await ask(id, message)) };
        run.right = right(run.answer);
        runs.push(run);
        console.log(JSON.stringify({ ...run, answer: run.answer.slice(0, 300) }));
        const expected = reader === 'auto' ? 'Expand' : 'built-in reader';
        check(`${reader}: ${id} read by ${expected}`, run.read_by.length && run.read_by.every((r) => r === expected), run.read_by.join(', '));
        check(`${reader}: ${id} answered right`, run.right, run.answer.slice(0, 160).replace(/\n/g, ' '));
      }
    }
    await fsp.writeFile(path.join(OUT, 'runs.json'), JSON.stringify(runs, null, 2));
    check('no renderer errors', app.errors().length === 0, app.errors().slice(0, 3).join(' | '));
  } catch (e) {
    check('run', false, e.stack);
  } finally {
    if (app) { try { process.kill(-app.child.pid); } catch { /* gone */ } }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.rm(scratch, { recursive: true, force: true });
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
