#!/usr/bin/env node
'use strict';
/*
 * Goals and reminders in a shared vault, live: two real Integra instances, a real (local)
 * HyperDHT, the real UI.
 *
 *   node bench/gui_shared_goals.js [--label <name>]
 *
 * Alice shares a vault and Bob joins it (as gui_collab.js does). Alice makes a plan of her own,
 * then shares it with the vault from its card's right-click menu. Bob's Goals pane shows it, marked
 * shared; Bob marks a goal done on the map and Alice's pane shows it done, "Done by Bob". Alice
 * unticks it and Bob sees it open again. A reminder Alice sets for "Everyone in Reading group"
 * shows on Bob's Reminders page, and one she keeps to herself does not. Alice locks the vault:
 * Bob's tick is refused and his map goes back. The look of everything matches a personal plan.
 *
 * Throwaway vaults and profiles only; the DHT is a testnet on 127.0.0.1; Chromium's mock keychain.
 * At most two app instances, and free memory is checked first (8 GB Mac).
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-shared-goals-${LABEL}`);
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const freeMemoryPercent = () => Number(/free percentage: (\d+)%/.exec(execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8' }))?.[1] || 0);

/** One instance (gui_collab.js's launcher, cut down): the vault window or the launcher, dialogs answered. */
async function launch(name, { profile, vault = null, env }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', ...(vault ? ['--vault', vault, '--open', 'Welcome.md'] : []), '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...env } });
  const app = { name, child, output: '' };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  if (!main) throw new Error(`${name}: the app never appeared`);
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => {
    const { dialog } = process.mainModule.require('electron');
    globalThis.__answers = { response: 1 };
    dialog.showMessageBox = async () => ({ response: __answers.response });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: __answers.save });
    return true;
  })()`);
  app.answer = (more) => app.main.js(`Object.assign(globalThis.__answers, ${JSON.stringify(more)}), true`);
  app.attach = async (file) => {
    let page;
    for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/' + file)); } catch { /* loading */ } }
    if (!page) throw new Error(`${name}: no ${file}`);
    app.page = await session(page.webSocketDebuggerUrl);
    await app.page.send('Page.enable');
  };
  app.js = (e) => app.page.js(e);
  app.until = async (expression, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); } return false; };
  app.shot = async (file) => { await delay(500); const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

const CM = "document.querySelector('.cm-content')";
const card = (title) => `[...document.querySelectorAll('.gh-card')].find((c) => c.querySelector('.gh-title')?.textContent === ${JSON.stringify(title)})`;
const node = (title) => `[...document.querySelectorAll('.gm-node')].find((n) => n.querySelector('.gm-label')?.textContent === ${JSON.stringify(title)})`;
const menuItem = (label) => `[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))`;
const openGoals = (app) => app.js("(() => { if (document.querySelector('section.goals').hidden) document.getElementById('toggle-goals').click(); return true; })()");
const toHome = (app) => app.js("(() => { const b = document.querySelector('.gv-tabs [data-page=home]') || [...document.querySelectorAll('section.goals button')].find((x) => x.dataset.page === 'home'); b?.click(); return Boolean(b); })()");

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const free = freeMemoryPercent();
  if (free < 15) { console.error(`Only ${free}% memory free; close some apps and run again.`); process.exit(2); }
  check('enough free memory to run two instances', true, `${free}% free`);

  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-shared-goals-bench-'));
  const aRoot = path.join(base, 'Reading group'), bRoot = path.join(base, 'Bob', 'Reading group');
  await fsp.mkdir(aRoot, { recursive: true }); await fsp.mkdir(path.dirname(bRoot), { recursive: true });
  await fsp.writeFile(path.join(aRoot, 'Welcome.md'), '# Welcome\n\nThis week: chapter one.\n');
  const apps = [];
  const start = async (...a) => { const app = await launch(...a); apps.push(app); return app; };
  try {
    // --- Alice shares the vault; Bob joins (as gui_collab.js) -------------------------------------
    const alice = await start('alice', { profile: path.join(base, 'alice-profile'), vault: aRoot, env });
    await alice.attach('index.html');
    await alice.until(`${CM} && ${CM}.innerText.includes('chapter one')`);
    await alice.until("!document.getElementById('share-area').hidden");
    await alice.js("document.getElementById('share-button').click()");
    await alice.until("!!document.querySelector('.social-action[data-action=share]')");
    await alice.js("document.querySelector('.social-action[data-action=share]').click()");
    await alice.until("document.querySelector('.share-panel:not([hidden]) h2')?.textContent === 'Share this vault'");
    await alice.js("(() => { document.querySelector('.share-panel input').value = 'Alice'; [...document.querySelectorAll('.share-panel button')].find((b) => b.textContent === 'Share…').click(); return true; })()");
    await alice.until("document.getElementById('share-button').classList.contains('is-shared')");
    await alice.js('window.integra.collab.invite()');
    const invite = execFileSync('pbpaste', { encoding: 'utf8' }).trim();
    await alice.js("document.getElementById('share-button').click()");

    const bob = await start('bob', { profile: path.join(base, 'bob-profile'), env });
    await bob.attach('launch.html');
    await bob.until("document.body.dataset.view === 'home'");
    await bob.answer({ save: bRoot });
    await bob.js("document.getElementById('join').click()");
    await bob.js(`(() => { const t = document.getElementById('join-invite'); t.value = ${JSON.stringify(invite)}; t.dispatchEvent(new Event('input')); return true; })()`);
    await bob.until("document.getElementById('join-preview').textContent.includes('Reading group')");
    await bob.js("(() => { document.getElementById('join-alias').value = 'Bob'; document.getElementById('join-form').requestSubmit(); return true; })()");
    await bob.attach('index.html');
    check('Bob joined and has Alice’s notes', await bob.until("[...document.querySelectorAll('.tree .row')].some((r) => r.textContent.includes('Welcome'))", 30000));

    // --- Alice: a plan of her own, then shared with the vault from its card ------------------------
    await alice.js("window.integra.goals.save({ title: 'Spring fair', children: [{ title: 'Book the hall', due: '2026-11-20' }, { title: 'Print posters' }] })");
    await alice.js("window.integra.goals.save({ title: 'My reading', children: [{ title: 'Chapter one' }] })");
    await openGoals(alice);
    await toHome(alice);
    await alice.until(`${card('Spring fair')}`);
    check('before sharing, the plan looks like any other (no Shared label)', await alice.js(`!${card('Spring fair')}.querySelector('.gh-shared')`));
    await alice.js(`(() => { const c = ${card('Spring fair')}; const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 20 })); return true; })()`);
    const offered = await alice.until(`${menuItem('Share with Reading group')}`, 5000);
    check('the card’s menu offers “Share with Reading group…”', offered);
    await alice.shot('alice-card-menu');
    await alice.js(`${menuItem('Share with Reading group')}.click()`);
    await alice.until(`${menuItem('Share “Spring fair” with everyone in Reading group')}`, 5000);
    await alice.js(`${menuItem('Share “Spring fair” with everyone in Reading group')}.click()`);
    check('shared: the card says “Shared · Reading group”', await alice.until(`${card('Spring fair')}?.querySelector('.gh-shared')?.textContent === 'Shared · Reading group'`, 8000));
    check('the plan kept to herself is not shared', await alice.js(`!${card('My reading')}.querySelector('.gh-shared')`));
    await alice.shot('alice-plans');

    // --- Bob sees it; he ticks a goal; Alice sees it done, by Bob ---------------------------------
    await openGoals(bob);
    await toHome(bob);
    const t0 = Date.now();
    const arrived = await bob.until(`${card('Spring fair')}?.querySelector('.gh-shared')`, 20000);
    check('Bob’s Goals pane shows the shared plan, marked shared', arrived, `${Date.now() - t0} ms`);
    check('Bob does not see Alice’s own plan', !(await bob.js(`Boolean(${card('My reading')})`)));
    await bob.shot('bob-plans');
    await bob.js(`${card('Spring fair')}.click()`);
    await bob.until(`${node('Book the hall')}`);
    check('Bob’s map says the plan is shared', await bob.js("[...document.querySelectorAll('section.goals *')].some((e) => e.children.length === 0 && /Shared · Reading group/.test(e.textContent))"));
    await bob.js(`${node('Book the hall')}.querySelector('.gm-hit').click()`);
    await bob.until("document.querySelector('.gd-state.is-done')");
    await bob.js("document.querySelector('.gd-state.is-done').click()");
    await bob.until(`${node('Book the hall')}?.classList.contains('is-done')`, 5000);
    await bob.shot('bob-ticked');

    await alice.js(`${card('Spring fair')}.click()`);
    const t1 = Date.now();
    const done = await alice.until(`${node('Book the hall')}?.classList.contains('is-done')`, 20000);
    check('Alice’s map shows Bob’s tick, live', done, `${Date.now() - t1} ms`);
    await alice.js(`${node('Book the hall')}.querySelector('.gm-hit').click()`);
    check('the goal says “Done by Bob”', await alice.until("[...document.querySelectorAll('.gd-chip')].some((c) => c.textContent === 'Done by Bob')", 5000));
    await alice.shot('alice-done-by-bob');

    // Alice unticks it, and renames the other goal: both reach Bob.
    await alice.js("document.querySelector('.gd-state.is-open').click()");
    await alice.js("window.integra.goals.list().then((ps) => { const p = ps.find((x) => x.title === 'Spring fair'); p.children[1].title = 'Print 50 posters'; return window.integra.goals.save(p); })");
    check('Alice reopening it reopens it for Bob', await bob.until(`${node('Book the hall')}?.classList.contains('is-open')`, 20000));
    check('a revised goal reaches Bob', await bob.until(`Boolean(${node('Print 50 posters')})`, 20000));

    // --- reminders: one for everyone, one just for Alice ------------------------------------------
    await alice.js("document.getElementById('view-reminders').click(); true");
    check('in a shared vault the reminder form asks who it is for', await alice.until("!document.querySelector('.rm-who').hidden && document.querySelector('.rm-who').textContent.includes('Everyone in Reading group')", 8000));
    const addReminder = (who, words) => alice.js(`(() => { const t = document.querySelector('.rm-text'); t.value = ${JSON.stringify(words)}; document.querySelector('.rm-who').value = ${JSON.stringify(who)}; [...document.querySelectorAll('.rm-chip')].find((b) => b.textContent === 'Tomorrow morning').click(); document.querySelector('.rm-add').click(); return true; })()`);
    await addReminder('everyone', 'Committee call');
    await alice.until("[...document.querySelectorAll('.rm-item')].some((r) => r.textContent.includes('Committee call'))");
    await addReminder('me', 'Buy stamps');
    await alice.until("[...document.querySelectorAll('.rm-item')].some((r) => r.textContent.includes('Buy stamps'))");
    await alice.shot('alice-reminders');
    await bob.js("document.getElementById('view-reminders').click(); true");
    const t2 = Date.now();
    const got = await bob.until("[...document.querySelectorAll('.rm-item')].some((r) => r.textContent.includes('Committee call') && r.textContent.includes('Everyone in Reading group · set by Alice'))", 20000);
    check('Bob’s Reminders show the group’s reminder, set by Alice', got, `${Date.now() - t2} ms`);
    check('Alice’s own reminder stays hers', !(await bob.js("[...document.querySelectorAll('.rm-item')].some((r) => r.textContent.includes('Buy stamps'))")));
    await bob.shot('bob-reminders');

    // --- lockdown: Bob's tick is refused and his map goes back --------------------------------------
    await alice.js("window.integra.collab.setLocked ? window.integra.collab.setLocked(true) : null");
    const locked = await bob.until("window.integra.goals.list().then((ps) => /locked/.test(ps.find((p) => p.title === 'Spring fair')?.shared?.reason || ''))", 20000);
    check('Alice locks the vault; Bob’s copy knows', locked);
    if (locked) {
      await bob.js(`${node('Book the hall')}.querySelector('.gm-hit').click()`);
      await bob.until("document.querySelector('.gd-state.is-done')");
      await bob.js("document.querySelector('.gd-state.is-done').click()");
      const back = await bob.until(`${node('Book the hall')}?.classList.contains('is-open')`, 8000);
      check('in lockdown Bob’s tick is refused and the goal goes back to open', back);
      await bob.shot('bob-locked');
    }

    for (const app of apps) check(`${app.name}: no renderer errors`, app.errors().length === 0, app.errors().slice(0, 2).join(' | '));
  } catch (error) {
    check('ran to the end', false, error.stack);
  } finally {
    for (const app of apps) await app.quit();
    await testnet.destroy();
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed · ${OUT}`);
    await fsp.rm(base, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
  }
})();
