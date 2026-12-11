#!/usr/bin/env node
'use strict';
/*
 * Pinned notes and the status bar, live in the real app.
 *
 *   node bench/gui_pins.js [--label <name>]
 *
 * The bar: pin at the left (grey, red on hover, filled red when pinned), the Integra mark in the
 * centre, the counts at the right with no reading time; reading view folds it away. The rule
 * (user): a note on screen always has its bar, unless reading view is on — watched on every frame
 * of the whole run, through a reload, note switches, a note beside Goals and a shared vault.
 * Pins: the pinned section atop the tree under a "Pinned" label, Pin from the tree's menu, a pin
 * following a move and leaving with the Trash, unpinning, and the same in a shared vault.
 *
 * A throwaway vault and profile; the DHT (for sharing) is a testnet on 127.0.0.1; mock keychain.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-pins-${LABEL}`);
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Every frame: a note on screen outside reading view, and whether its bar was there. */
const WATCH = `window.__bar = { frames: 0, missing: 0 }; (function watch() {
  const page = document.querySelector('.cm-editor'), bar = document.getElementById('statusbar');
  const note = page && !page.hidden && page.getBoundingClientRect().height > 0 && document.querySelector('.cm-content')?.textContent.trim();
  if (note && !page.classList.contains('is-reading')) {
    window.__bar.frames += 1;
    if (!bar || bar.hidden || getComputedStyle(bar).visibility !== 'visible') window.__bar.missing += 1;
  }
  requestAnimationFrame(watch); })();`;

async function launch({ profile, vault, env }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...env } });
  const app = { child, output: '' };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => { const { dialog, shell } = process.mainModule.require('electron'); const fs = process.mainModule.require('node:fs');
    dialog.showMessageBox = async () => ({ response: 1 }); shell.trashItem = async (f) => fs.rmSync(f, { recursive: true }); return true; })()`);
  let page;
  for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/index.html')); } catch { /* loading */ } }
  app.page = await session(page.webSocketDebuggerUrl);
  await app.page.send('Page.enable');
  // The rule's watcher, on every page load from the very first frame (reloads included).
  await app.page.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
  app.js = (e) => app.page.js(e);
  app.until = async (expression, ms = 15000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); } return false; };
  app.click = (selector) => app.js(`document.querySelector(${JSON.stringify(selector)}).click(), true`);
  app.shot = async (file, selector) => {
    await delay(400);
    const clip = selector && await app.js(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, 420), scale: 1 }; })()`);
    const { data } = await app.page.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
    await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64'));
  };
  // :hover through the inspector: a synthetic pointer is unreliable while another window is in front.
  app.hover = async (selector, on = true) => {
    await app.page.send('DOM.enable'); await app.page.send('CSS.enable');
    const { root } = await app.page.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await app.page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await app.page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on ? ['hover'] : [] });
  };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

const CRIMSON = 'rgb(200, 16, 46)';
const color = (sel) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)})).color`;
const pinned = "[...document.querySelectorAll('#tree .row[data-pinned=\"true\"]')].map((r) => r.querySelector('.name').textContent)";
const open = (p) => `document.querySelector('.row[data-path="${p}"]:not([data-pinned])').click(), true`;

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-pins-bench-'));
  const root = path.join(base, 'Notebook');
  await fsp.mkdir(path.join(root, 'Archive'), { recursive: true });
  await fsp.mkdir(path.join(root, 'Projects'), { recursive: true });
  await fsp.writeFile(path.join(root, 'Welcome.md'), '# Welcome\n\nA few words to count.\n');
  await fsp.writeFile(path.join(root, 'Projects', 'Spring fair.md'), '# Spring fair\n');
  await fsp.writeFile(path.join(root, 'Archive', 'Old minutes.md'), '# Old minutes\n');
  await fsp.writeFile(path.join(root, 'Call notes.md'), 'No heading here, so the file name is the title.\n');
  const watched = { frames: 0, missing: 0 };
  let app;
  const tally = async () => {
    const b = await app.js('window.__bar');
    watched.frames += b.frames; watched.missing += b.missing;
    await app.js('window.__bar = { frames: 0, missing: 0 }, true');
  };
  try {
    app = await launch({ profile: path.join(base, 'profile'), vault: root, env });
    // The watcher missed this first load; a reload is the launcher's path, from the very first frame.
    await app.page.send('Page.reload');
    await app.until("!document.getElementById('statusbar').hidden && document.getElementById('status-counts').textContent.includes('words')");
    await delay(1500);
    await tally();

    // --- the bar ----------------------------------------------------------------------------------
    const bar = await app.js(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const b = r('#statusbar'), m = r('.status-mark');
      return { pin: r('#pin-note').left - b.left, mark: Math.abs(m.left + m.width / 2 - (b.left + b.width / 2)), counts: b.right - r('#status-counts').right,
        text: document.getElementById('status-counts').textContent }; })()`);
    check('the bar: pin at the left edge, the mark centred, the counts at the right', bar.pin < 40 && bar.mark < 2 && bar.counts < 40, JSON.stringify(bar));
    check('the counts have no reading time', /words/.test(bar.text) && !/read/.test(bar.text), bar.text);
    const idle = await app.js(color('#pin-note'));
    await app.hover('#pin-note');
    await app.until(`${color('#pin-note')} === '${CRIMSON}'`, 2000); // the colour eases over 120 ms
    const hovered = await app.js(color('#pin-note'));
    await app.hover('#pin-note', false);
    check('the pin is grey, red under the pointer; the counts and the mark grey', idle !== CRIMSON && hovered === CRIMSON
      && (await app.js(color('#status-counts'))) === idle && (await app.js(color('.status-mark'))) === idle, `${idle} → ${hovered}`);

    await app.click('.tb-read');
    const folded = await app.until("getComputedStyle(document.getElementById('statusbar')).visibility === 'hidden' && document.getElementById('statusbar').getBoundingClientRect().height === 0", 3000);
    await app.click('.tb-read');
    const unfolded = await app.until("getComputedStyle(document.getElementById('statusbar')).visibility === 'visible' && document.getElementById('statusbar').getBoundingClientRect().height === 45", 3000);
    check('reading view folds the bar away; editing brings it back', folded && unfolded);

    // The file name, set as the title above a note without its own heading, is for editing only.
    await app.js(open('Call notes.md'));
    const editingTitle = await app.until("document.querySelector('.inline-title')?.value === 'Call notes' && !document.querySelector('.inline-title').hidden", 5000);
    await app.click('.tb-read');
    const readingTitle = await app.until("document.querySelector('.inline-title').hidden && document.querySelector('.inline-title-slot').getBoundingClientRect().height === 0", 3000);
    await app.click('.tb-read');
    const backTitle = await app.until("!document.querySelector('.inline-title').hidden", 3000);
    check('reading view hides the file name; editing shows it again', editingTitle && readingTitle && backTitle);
    await app.js(open('Welcome.md'));
    await app.until("document.getElementById('crumb').textContent === 'Welcome.md'");

    // --- pins -------------------------------------------------------------------------------------
    await app.click('#pin-note');
    await app.until(`${pinned}.length === 1`);
    check('pinned: the section sits atop the tree under a quiet “Pinned” label', await app.js(`(() => { const rows = [...document.querySelectorAll('#tree > *')];
      return rows[0].className === 'pin-head' && rows[0].textContent === 'Pinned' && !rows[0].querySelector('.logo')
        && rows.findIndex((r) => r.className === 'pin-end') < rows.findIndex((r) => r.dataset.kind === 'dir'); })()`));
    check('the pin is filled red while the note is pinned', await app.until(`${color('#pin-note')} === '${CRIMSON}'`, 2000) && await app.js("document.getElementById('pin-note').getAttribute('aria-pressed') === 'true'"));
    await app.js(`(() => { const r = document.querySelector('.row[data-path="Projects/Spring fair.md"]'); const b = r.getBoundingClientRect();
      r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 20, clientY: b.top + 5 })); return true; })()`);
    await app.until("[...document.querySelectorAll('.ex-menu-item')].some((b) => b.textContent === 'Pin to the top')", 5000);
    await app.js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent === 'Pin to the top').click(), true");
    check('“Pin to the top” in the tree’s menu; the newest pin first', await app.until(`JSON.stringify(${pinned}) === '["Spring fair","Welcome"]'`));
    await app.shot('tree-pinned', '#panel-left');
    await app.shot('statusbar', '#statusbar');

    // Switching notes, and a note beside Goals: the bar never drops (the watcher counts).
    for (const p of ['Projects/Spring fair.md', 'Archive/Old minutes.md', 'Welcome.md']) { await app.js(open(p)); await delay(300); }
    await app.click('#toggle-goals');
    await app.until("!document.querySelector('section.goals').hidden");
    await app.js(open('Welcome.md'));
    check('a note opened beside Goals has its bar', await app.until("document.querySelector('.center').classList.contains('is-split') && getComputedStyle(document.getElementById('statusbar')).visibility === 'visible'", 8000));
    await app.click('#toggle-goals');
    await delay(400);

    await app.js("window.integra.vault.rename('Projects', 'Archive/Projects').then(() => true)");
    check('moving its folder takes the pin along', await app.until("window.integra.pins.list().then((l) => JSON.stringify(l) === '[\"Welcome.md\",\"Archive/Projects/Spring fair.md\"]')"));
    await app.js("window.integra.vault.trash('Archive').then(() => true)");
    check('trashing it removes the pin', await app.until("window.integra.pins.list().then((l) => JSON.stringify(l) === '[\"Welcome.md\"]')"));
    await app.js(open('Welcome.md'));
    await app.until("document.getElementById('pin-note').getAttribute('aria-pressed') === 'true'");
    await app.click('#pin-note');
    check('unpinning the last note removes the section', await app.until("!document.querySelector('.pin-head') && !document.querySelector('[data-pinned]')"));

    // --- the same vault, shared -------------------------------------------------------------------
    await app.click('#share-button');
    await app.until("document.querySelector('.share-panel:not([hidden]) h2')?.textContent === 'Share this vault'");
    await app.js("(() => { document.querySelector('.share-panel input').value = 'Alice'; [...document.querySelectorAll('.share-panel button')].find((b) => b.textContent === 'Share…').click(); return true; })()");
    const shared = await app.until("document.getElementById('share-button').classList.contains('is-shared')", 20000);
    await app.click('#share-button');
    await app.js(open('Welcome.md'));
    await app.until("!document.getElementById('statusbar').hidden");
    await app.click('#pin-note');
    check('in a shared vault pinning works the same', shared && await app.until(`${pinned}[0] === 'Welcome'`));
    check('…and the pins stay out of the vault folder (each member’s own)', !fs.readdirSync(root, { recursive: true }).some((f) => /pin/i.test(String(f))));

    await tally();
    check('the rule: never a frame with a note on screen and no bar, outside reading view', watched.frames > 200 && watched.missing === 0, `${watched.frames} frames watched, ${watched.missing} without the bar`);
    check('no renderer errors', app.errors().length === 0, app.errors().slice(0, 2).join(' | '));
  } catch (error) {
    check('ran to the end', false, error.stack);
  } finally {
    await app?.quit();
    await testnet.destroy();
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed · ${OUT}`);
    await fsp.rm(base, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
  }
})();
