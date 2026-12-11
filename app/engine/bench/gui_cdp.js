'use strict';
/*
 * Driving Integra GUI instances over CDP, for the benches that need more than one (gui_share.js,
 * gui_community.js). Each instance runs on its own vault and profile; its system dialogs and
 * external opens are replaced, from the main process's inspector, with ones that record what
 * they would have shown and answer from `answers` (changed later with `app.answer({...})`).
 */
const { spawn } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');

const GUI = '/Users/anonymous/Documents/Integra GUI';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };

/** A CDP session on a websocket: `send(method, params)` and `js(expression)`. */
async function session(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let seq = 0; const pending = new Map();
  socket.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  // Every request gives up after `timeout`: a page that closes (the launcher, when its vault opens)
  // never answers, and a bench must fail in words rather than wait forever.
  const send = async (method, params = {}, timeout = 30000) => {
    const id = ++seq;
    const r = new Promise((res, rej) => { pending.set(id, res); setTimeout(() => { if (pending.delete(id)) rej(new Error(`${method} got no answer in ${timeout / 1000} s`)); }, timeout); });
    socket.send(JSON.stringify({ id, method, params }));
    return (await r).result;
  };
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r?.result?.value;
  };
  return { send, js, close: () => socket.close() };
}

/** One app instance on its own vault and profile, with its system dialogs answered from `answers`. */
async function launch(name, { vault, profile, engine, keychain, answers = {}, env = {}, out, response = 0, demo = true, appPath = '.', openGoals = false, executable = null }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const child = spawn(executable || path.join(GUI, 'node_modules/.bin/electron'),
    [...(executable ? [] : [appPath]), '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port, ...(!executable ? ['--inspect=' + inspect] : []), ...(demo ? ['--assistant-demo'] : [])],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_ENGINE: engine, INTEGRA_KEYCHAIN: keychain, ...env } });
  const app = { name, child, output: '' };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let page; let main;
  for (let n = 0; n < 150 && !(page && (main || executable)); n++) {
    await delay(100);
    try { page = page || (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    try { if (!executable) main = main || (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ }
  }
  if (!page || (!executable && !main)) throw new Error(`${name}: the app never appeared`);
  app.main = main ? await session(main.webSocketDebuggerUrl) : { close() {} };
  if (main) await app.main.js(`(() => {
    const { dialog, shell } = process.mainModule.require('electron');
    globalThis.__answers = { response: ${response}, ...${JSON.stringify(answers)} };
    globalThis.__dialogs = [];
    dialog.showMessageBox = async (_w, o) => { __dialogs.push({ kind: 'confirm', type: o.type, message: o.message, detail: o.detail, buttons: o.buttons }); return { response: __answers.response }; };
    dialog.showSaveDialog = async (_w, o) => { __dialogs.push({ kind: 'save', defaultPath: o.defaultPath }); return { canceled: false, filePath: __answers.save || path.join(__answers.saveDir, path.basename(o.defaultPath)) }; };
    dialog.showOpenDialog = async (_w, o) => { __dialogs.push({ kind: 'open', title: o.title }); return { canceled: false, filePaths: [__answers.open] }; };
    shell.openExternal = async (url) => { __dialogs.push({ kind: 'external', url }); };
    shell.showItemInFolder = (file) => { __dialogs.push({ kind: 'finder', file }); };
    const path = process.mainModule.require('node:path');
    return true;
  })()`);
  app.answer = (more) => app.main.js(`Object.assign(globalThis.__answers, ${JSON.stringify(more)}), true`);
  app.page = await session(page.webSocketDebuggerUrl);
  const { js, send } = app.page;
  app.until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression)) return true; await delay(100); } return false; };
  app.shot = async (file) => { await delay(500); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(out, `${file}.png`), Buffer.from(data, 'base64')); };
  app.clickText = (sel, text) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  app.dialogs = () => app.main.js('globalThis.__dialogs');
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
  await app.until("!!document.querySelector('.cm-content')", 15000);
  await send('Page.enable');
  // Ordinary previews start where the app starts; Goals benches opt into their own surface.
  if (openGoals) {
    await js("document.getElementById('toggle-goals').click(); true");
    if (!await app.until("!document.querySelector('section.goals').hidden")) throw new Error(`${name}: Goals did not open`);
  }
  return app;
}


module.exports = { launch, session, freePort, delay, GUI };
