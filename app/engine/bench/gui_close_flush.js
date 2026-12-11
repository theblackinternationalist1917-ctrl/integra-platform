#!/usr/bin/env node
'use strict';
/*
 * Typing is never lost to quitting or closing the window (Integra GUI src/main/closeFlush.js).
 *
 * The note saves 0.8 s after typing stops. This types into a note on a throwaway vault, then within
 * 100 ms quits the app (as ⌘Q does) or closes its window, and reads the file once the app is gone.
 *
 *   node bench/gui_close_flush.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launch({ profile, vault }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const app = { child, output: '', exited: new Promise((r) => child.on('exit', r)) };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main, page;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/index.html')); } catch { /* loading */ } }
  app.page = await session(page.webSocketDebuggerUrl);
  for (let n = 0; n < 150 && !(await app.page.js("Boolean(document.querySelector('.cm-content')?.textContent.includes('Welcome'))").catch(() => false)); n++) await delay(100);
  return app;
}

async function run(how, base) {
  const vault = path.join(base, `vault-${how}`), profile = path.join(base, `profile-${how}`);
  await fsp.mkdir(vault, { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  const app = await launch({ profile, vault });
  const typed = `typed just before ${how} ${Date.now()}`;
  await app.page.js(`(() => { const c = document.querySelector('.cm-content'); c.focus(); document.execCommand('insertText', false, ${JSON.stringify(typed)}); return true; })()`);
  await delay(80);
  const before = fs.readFileSync(path.join(vault, 'Welcome.md'), 'utf8');
  if (how === 'quit') app.main.js("process.mainModule.require('electron').app.quit(), true").catch(() => {});
  else app.main.js("process.mainModule.require('electron').BrowserWindow.getAllWindows().forEach((w) => w.close()), true").catch(() => {});
  if (how === 'close') { await delay(3500); app.main.js("process.mainModule.require('electron').app.quit(), true").catch(() => {}); }
  // An attached inspector keeps the process alive after quitting: let go of it, as a person's Mac has none.
  await delay(300); app.page.close(); app.main.close();
  const gone = await Promise.race([app.exited.then(() => true), delay(15000).then(() => false)]);
  if (!gone) try { process.kill(-app.child.pid); } catch { /* gone */ }
  const after = fs.readFileSync(path.join(vault, 'Welcome.md'), 'utf8');
  check(`${how}: the note was not yet saved when it began`, !before.includes(typed));
  check(`${how}: the app ended`, gone);
  check(`${how}: what was typed is in the file`, after.includes(typed), JSON.stringify(after.slice(0, 80)));
}

(async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-close-flush-'));
  try { await run('quit', base); await run('close', base); }
  finally { await fsp.rm(base, { recursive: true, force: true }); }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
