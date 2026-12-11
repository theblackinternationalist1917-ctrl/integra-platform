#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's reminders and the assistant's Markdown, end to end, in the real app over CDP:
 * the real engine from this repo's source, talking to a scripted model on localhost
 * (bench/scripted_model.py), so the path is known and no key is needed.
 *
 *   node bench/gui_reminders.js [--label <name>]
 *
 * Checks: "what's this about" is answered from the open note; an answer's **bold**, lists, headings, code and tables are drawn, with no marks left;
 * the Reminders page sits beside Up next; a reminder added by hand is listed and kept on disk;
 * the assistant's set_reminder lands on the page marked as its own; a reminder due is sent as a
 * system notification once, and clicking it opens the panel on Reminders; a goal's deadline is
 * notified too, and clicking that opens Goals; no renderer errors.
 * Runs on a throwaway vault and profile. Screenshots go to bench/results/gui-reminders-<label>/.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { launch } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'scripted'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-reminders-${LABEL}`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-reminders-'));
  const vault = path.join(scratch, 'vault');
  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(vault); await fsp.mkdir(profile);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
  await fsp.mkdir(path.join(vault, 'Sources'));
  await fsp.writeFile(path.join(vault, 'Sources', 'Kollontai 1921.md'), '# Kollontai\n\nA speech.\n');
  const modelPort = await freePort();
  const model = spawn(path.join(HARNESS, '.venv/bin/python'), [path.join(__dirname, 'scripted_model.py'), String(modelPort)], { stdio: 'ignore' });
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: `http://127.0.0.1:${modelPort}/v1`, key_env: 'SCRIPTED_API_KEY', model: 'scripted', verifier: 'rules' } } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'reminders.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'reminders', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'reminders', keychain]);

  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
  let app;
  try {
    app = await launch('reminders', { vault, profile, engine, keychain, out: OUT, demo: false, env: { SCRIPTED_API_KEY: 'scripted' } });
    const { js } = app.page;
    // Notifications are recorded, not shown; the last one can be clicked from here.
    await app.main.js(`(() => {
      const { Notification } = process.mainModule.require('electron');
      globalThis.__notes = [];
      Notification.prototype.show = function () { __notes.push(this); };
      return true;
    })()`);
    const notes = () => app.main.js('__notes.map((n) => ({ title: n.title, body: n.body }))');
    const ask = async (text) => {
      await js(`(() => { const p = document.getElementById('prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('send').click(); return true; })()`);
      return app.until("document.getElementById('send').dataset.state === 'send' && !document.querySelector('.msg[data-draft]') && document.querySelectorAll('.msg[data-from=assistant]').length > 0", 60000);
    };
    const last = "[...document.querySelectorAll('.msg[data-from=assistant]')].at(-1)";

    // --- Markdown in the chat ---------------------------------------------------------------------
    check('a plain question is answered', await ask('Show me some formatting'));
    await app.until(`${last}.querySelector('strong')`, 5000);
    const plain = await js(`(() => { const m = ${last}; return { strong: m.querySelector('strong')?.textContent, em: m.querySelector('em')?.textContent,
      code: m.querySelector('code')?.textContent, ol: m.querySelectorAll('ol > li').length, quote: m.querySelector('blockquote')?.textContent,
      marks: /\\*\\*|\`/.test(m.textContent), weight: getComputedStyle(m.querySelector('strong')).fontWeight } })()`);
    check('**bold**, *italic*, `code`, a numbered list and a quote are drawn', plain.strong === 'Bold' && plain.em === 'italic' && plain.code === 'code' && plain.ol === 2 && plain.quote?.includes('a quote'), JSON.stringify(plain));
    check('no Markdown marks are left in the text', !plain.marks);
    check('bold is heavier than the text around it', Number(plain.weight) >= 600, plain.weight);
    await app.shot('1-markdown');

    // --- the open note goes with the question ------------------------------------------------------
    check('"what\u2019s this about" is answered', await ask("What's this about?"));
    const about = await js(`(() => { const m = ${last}; return { strong: m.querySelector('strong')?.textContent, cites: m.querySelectorAll('.cite').length, text: m.textContent } })()`);
    check('it is answered from the note being viewed, with a citation', about.strong === 'Welcome.md' && about.cites === 1 && about.text.includes('A scratch vault'), JSON.stringify(about));

    // --- attaching notes and folders: the paperclip, and @ -----------------------------------------
    await js("document.querySelector('.attach-button').click(); true");
    check('the paperclip opens the attach list', await app.until("!document.querySelector('.ap').hidden && document.querySelectorAll('.ap-row').length > 0"));
    await js("(() => { const s = document.querySelector('.ap-search'); s.value = 'kollon'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()");
    await app.until("document.querySelectorAll('.attach-chips .gw-chip').length === 1");
    check('searching and Return attaches the note', await js("document.querySelector('.attach-chips').textContent.includes('Kollontai 1921')"));
    await js("(() => { const p = document.getElementById('prompt'); p.focus(); p.value = 'Compare @'; p.setSelectionRange(9, 9); p.dispatchEvent(new InputEvent('input', { data: '@', inputType: 'insertText' })); return true; })()");
    check('typing @ opens the list and leaves no @ behind', await app.until("!document.querySelector('.ap').hidden") && await js("document.getElementById('prompt').value === 'Compare '"));
    await js("(() => { const s = document.querySelector('.ap-search'); s.value = 'Sources'; s.dispatchEvent(new Event('input')); const row = [...document.querySelectorAll('.ap-row')].find((r) => r.querySelector('.ap-name').textContent === 'Sources' && !r.querySelector('.ap-where').textContent); row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true; })()");
    check('a folder can be attached', await app.until("document.querySelectorAll('.attach-chips .gw-chip').length === 2"));
    await app.shot('2a-attached');
    check('a question with attachments is answered', await ask('Compare these'));
    const saw = await js(`${last}.textContent`);
    check('the engine was told to read the note and list the folder', saw.includes('Sources/Kollontai 1921.md') && saw.includes('Sources/'), saw);
    check('the question shows its attachments, and the chips are cleared', await js("[...document.querySelectorAll('.msg[data-from=you]')].at(-1).querySelectorAll('.attach-item').length === 2 && !document.querySelector('.attach-chips .gw-chip')"));

    // --- the assistant sets a reminder ------------------------------------------------------------
    check('"remind me" is answered', await ask('Remind me in two minutes to stretch'));
    await app.until(`${last}.querySelector('table')`, 5000);
    const set = await js(`(() => { const m = ${last}; return { h: m.querySelector('h2')?.textContent, rows: m.querySelectorAll('table tr').length, text: m.textContent } })()`);
    check('the answer after set_reminder is drawn with its heading and table', set.h === 'Reminder set' && set.rows === 2, JSON.stringify(set).slice(0, 200));
    const stored = () => JSON.parse(fs.readFileSync(path.join(profile, 'reminders.json'), 'utf8')).reminders;
    const mine = stored().find((r) => r.source === 'assistant');
    check('the assistant’s reminder is kept app-wide, two minutes ahead', mine && mine.text === 'Stretch' && Math.abs(mine.at - (Date.now() + 120000)) < 90000, JSON.stringify(mine));
    await app.shot('2-assistant-reminder');

    // --- the Reminders page -----------------------------------------------------------------------
    const order = await js("[...document.querySelectorAll('.assistant-tools button')].map((b) => b.id)");
    check('Reminders sits beside Up next', order.indexOf('view-reminders') === order.indexOf('view-path') + 1, order.join(' '));
    await js("document.getElementById('view-reminders').click(); true");
    await app.until("document.querySelector('.rm-item')");
    const listed = await js("[...document.querySelectorAll('.rm-item')].map((r) => r.textContent)");
    check('the assistant’s reminder is listed and marked as its own', listed.some((t) => t.includes('Stretch') && t.includes('Set by the assistant')), listed.join(' | '));
    const quick = await js("[...document.querySelectorAll('.rm-chip')].map((b) => b.textContent)");
    check('quick times are offered', quick.includes('In 1 hour') && quick.includes('Tomorrow morning'), quick.join(' · '));
    await js(`(() => { const t = document.querySelector('.rm-text'); t.value = 'Send the proofs'; [...document.querySelectorAll('.rm-chip')].find((b) => b.textContent === 'Tomorrow morning').click(); document.querySelector('.rm-add').click(); return true; })()`);
    await app.until("[...document.querySelectorAll('.rm-item')].some((r) => r.textContent.includes('Send the proofs'))");
    const byHand = stored().find((r) => r.text === 'Send the proofs');
    const morning = new Date(); morning.setDate(morning.getDate() + 1); morning.setHours(9, 0, 0, 0);
    check('a reminder added by hand is listed and kept, at the time chosen', byHand?.source === 'you' && byHand.at === morning.getTime(), JSON.stringify(byHand));
    await js("(() => { const t = document.querySelector('.rm-text'); t.value = 'Too late'; document.querySelector('.rm-time').value = '2001-01-01T10:00'; document.querySelector('.rm-add').click(); return true; })()");
    await app.until("document.querySelector('.rm-error').textContent");
    check('a time that has passed is refused in words', /passed/.test(await js("document.querySelector('.rm-error').textContent")));
    await js("document.querySelector('.rm-text').value = ''; true");
    await app.shot('3-reminders-page');

    // --- the notification -------------------------------------------------------------------------
    await js("integra.reminders.add('Check the oven', Date.now() + 3000)");
    for (let t = 0; t < 15000 && !(await notes()).some((n) => n.body === 'Check the oven'); t += 250) await delay(250);
    await delay(1500);
    const sent = (await notes()).filter((n) => n.body === 'Check the oven');
    check('a reminder due is sent as a notification, once', sent.length === 1 && sent[0].title === 'Reminder', JSON.stringify(sent));
    await app.until("[...document.querySelectorAll('.rm-item.is-shown')].some((r) => r.textContent.includes('Check the oven'))");
    check('once shown it moves to Earlier', await js("[...document.querySelectorAll('.rm-item.is-shown')].some((r) => r.textContent.includes('Check the oven'))"));
    await js("document.querySelector('.activity-back').click(); true");
    await app.until("!document.getElementById('panel-right').classList.contains('is-activity')");
    await js("document.getElementById('panel-right').dataset.open = 'false'; true");
    await app.main.js("__notes.at(-1).emit('click'); true");
    const opened = await app.until("document.getElementById('panel-right').dataset.open === 'true' && document.getElementById('view-reminders').classList.contains('is-on')", 5000);
    check('clicking the notification opens the panel on Reminders', opened);
    await app.shot('4-after-notification');

    // --- a goal's deadline (goals/reminders.js, checked every minute) ------------------------------
    await js(`(() => { const d = new Date(Date.now() + 60000); const p = (n) => String(n).padStart(2, '0');
      const due = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
      return integra.goals.save({ title: 'Edition', remind: [0], children: [{ title: 'Send to the printer', due }] }).then(() => true); })()`);
    for (let t = 0; t < 150000 && !(await notes()).some((n) => n.title === 'Send to the printer'); t += 1000) await delay(1000);
    const goal = (await notes()).filter((n) => n.title === 'Send to the printer');
    check('a goal’s deadline is sent as a notification', goal.length === 1 && /^Edition · /.test(goal[0].body), JSON.stringify(goal));
    await app.main.js("__notes.at(-1).emit('click'); true");
    check('clicking it opens Goals', await app.until("!document.querySelector('section.goals').hidden", 5000));
    await app.shot('5-goal-deadline');

    const errors = app.errors();
    check('no renderer errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (error) {
    check('the run finished', false, error.stack || String(error));
  } finally {
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    model.kill();
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed — screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
