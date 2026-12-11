#!/usr/bin/env node
'use strict';
/*
 * The installed Integra.app, opening a shared plan the way a double-click in Finder does.
 *
 *   node bench/gui_installed_open.js
 *
 * Runs ~/Applications/Integra.app itself on a throwaway vault, profile and keychain, then hands a
 * .integraplan to macOS with `open` — LaunchServices picks the app and delivers the file, exactly
 * as for a double-click. The confirmation is answered from the main process's inspector (it
 * records what it would have shown). Checks: macOS names Integra as the file's app; the running
 * app receives it; the confirmation appears; the plan is added to the throwaway profile only.
 */
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const APP = path.join(os.homedir(), 'Applications/Integra.app');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  if (spawnSync('/usr/bin/pgrep', ['-f', `${APP}/Contents/MacOS/`]).status === 0) { console.error('Quit Integra first: the file would go to the running copy'); process.exit(2); }
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-installed-open-'));
  const [vault, profile] = [path.join(scratch, 'vault'), path.join(scratch, 'profile')];
  await fsp.mkdir(vault); await fsp.mkdir(profile);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: {} }));
  const keychain = path.join(scratch, 'open.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'o', keychain]);
  const share = require(path.join(GUI, 'src/main/goals/share.js'));
  const plan = path.join(scratch, 'Shared with you.integraplan');
  await fsp.writeFile(plan, share.encode({ format: 'integra.plan', version: 1, plan: { title: 'Shared with you', goals: [{ title: 'First step', day: 1 }] }, files: [] }));

  const handler = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(${JSON.stringify(plan)})).path.js`], { encoding: 'utf8' }).trim();
  check('macOS opens .integraplan files with the installed Integra', handler === APP, handler);

  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(path.join(APP, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Welcome.md', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--inspect=${inspect}`],
    { stdio: 'ignore', detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let main;
  try {
    let page;
    for (let n = 0; n < 200 && !(main && page); n++) {
      await delay(100);
      try { main = main || (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ }
      try { page = page || (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    }
    if (!main || !page) throw new Error('the installed app never appeared');
    main = await session(main.webSocketDebuggerUrl);
    await main.js(`(() => { const { dialog } = process.mainModule.require('electron'); globalThis.__dialogs = [];
      dialog.showMessageBox = async (_w, o) => { __dialogs.push({ message: o.message, detail: o.detail }); return { response: 0 }; }; return true; })()`);
    const view = await session(page.webSocketDebuggerUrl);
    for (let n = 0; n < 100 && !(await view.js("!!document.querySelector('.cm-content')")); n++) await delay(100);
    await delay(1000); // the page has asked for anything waiting (goals:takeFocus)
    execFileSync('/usr/bin/open', [plan]); // LaunchServices, as a double-click
    let dialogs = [];
    for (let n = 0; n < 100 && !dialogs.length; n++) { await delay(100); dialogs = await main.js('globalThis.__dialogs'); }
    check('the running app receives the file and asks first', dialogs[0]?.message === 'Add “Shared with you” to your plans?', dialogs[0]?.message);
    let saved = [];
    for (let n = 0; n < 50 && !saved.length; n++) { await delay(100); saved = await fsp.readdir(path.join(profile, 'goals', 'plans')).catch(() => []); }
    check('the plan is added, to the throwaway profile', saved.length === 1);
    check('Goals opens at it', await view.js("new Promise((r) => setTimeout(() => r(document.querySelector('.gv-title')?.value), 1500))") === 'Shared with you');
    view.close();
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    main?.close?.();
    try { process.kill(-child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();
