#!/usr/bin/env node
'use strict';
/*
 * Arranging pins in Integra GUI, live in the real app, in a local vault:
 *
 *   node bench/gui_pin_groups.js [--label <name>]
 *
 * Through the page, as a person would: the section labels (a dash where folders have their
 * triangle) renamed in place from their right-click menu; a pin given its own name (the note keeps
 * its name); "Move to group…" → "New group…" named in its row; a pin dragged onto the group and
 * another dragged just above a pin; the group folded and unfolded by a click; a group inside a
 * group; "Remove group" keeping its pins; the Integra mark pinning to the local vault's General
 * Pins, renamed too; the status bar's pin putting a note where pins last went, and its
 * right-click menu choosing the group; and all of it still there after a reload.
 *
 * A throwaway vault and profile; mock keychain; dialogs answered in main.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-pin-groups-${LABEL}`);
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launch({ profile, vault }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const app = { child, output: '' };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => { const { dialog } = process.mainModule.require('electron'); dialog.showMessageBox = async () => ({ response: 1 }); return true; })()`);
  let page;
  for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/index.html')); } catch { /* loading */ } }
  app.page = await session(page.webSocketDebuggerUrl);
  await app.page.send('Page.enable');
  app.js = (e) => app.page.js(e);
  app.until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); } return false; };
  app.shot = async (file) => {
    await delay(400);
    const clip = await app.js(`(() => { const b = document.querySelector('.panel-scroll').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, 520), scale: 1 }; })()`);
    const { data } = await app.page.send('Page.captureScreenshot', { format: 'png', clip });
    await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64'));
  };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

// --- the pinned section, through the page ----------------------------------------------------------

/** The pinned part of the tree, one line: labels "#Name", rules "—", groups "Name[" … "]" by indent, pins by shown name. */
const PINNED = `(() => {
  const out = []; let depth = 0;
  for (const n of document.querySelectorAll('#tree .pin-head, #tree .pin-end, #tree .row[data-pinned="true"]')) {
    if (n.classList.contains('pin-head')) { while (depth > 0) { out.push(']'); depth -= 1; } out.push('#' + n.textContent); continue; }
    if (n.classList.contains('pin-end')) { while (depth > 0) { out.push(']'); depth -= 1; } out.push('—'); continue; }
    const d = Number(n.style.getPropertyValue('--depth') || 0);
    while (depth > d) { out.push(']'); depth -= 1; }
    const name = n.querySelector('.name').textContent;
    if (n.dataset.kind === 'pin-group') { out.push(name + (n.dataset.collapsed === 'true' ? '+' : '') + '['); depth = d + 1; }
    else out.push(name);
  }
  return out.join(' ').replace(/\\[ \\]/g, '[]').replace(/\\[ /g, '[').replace(/ \\]/g, ']');
})()`;
const rowSel = (s) => s.group ? `#tree .row[data-kind="pin-group"]` : `#tree .row[data-pinned="true"]:not([data-general])[data-path="${s.path}"]`;
/** Right-click on an element (by expression), then choose a menu item by its words. */
async function choose(app, target, label) {
  await app.js(`(() => { const t = ${target}; const b = t.getBoundingClientRect();
    t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 12, clientY: b.top + 6 })); return true; })()`);
  const found = await app.until(`[...document.querySelectorAll('.ex-menu-item')].some((b) => b.textContent.startsWith(${JSON.stringify(label)}))`, 3000);
  if (!found) return false;
  await app.js(`[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click(), true`);
  return true;
}
/** Type into the in-place name field and press Enter. */
async function type(app, text) {
  if (!await app.until("!!document.querySelector('#tree .tree-rename')", 3000)) return false;
  await app.js(`(() => { const i = document.querySelector('#tree .tree-rename'); i.value = ${JSON.stringify(text)}; return true; })()`);
  await app.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await app.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  return app.until("!document.querySelector('#tree .tree-rename')", 3000);
}
/** Drag one row onto another as the page sees it: dragstart, dragenter/over, drop, dragend, sharing one DataTransfer. */
const drag = (from, to) => `(() => {
  const a = document.querySelector(${JSON.stringify(from)}), b = document.querySelector(${JSON.stringify(to)}), dt = new DataTransfer();
  const box = b.getBoundingClientRect(), at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: box.left + 20, clientY: box.top + 6 };
  a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
  b.dispatchEvent(new DragEvent('dragenter', at)); b.dispatchEvent(new DragEvent('dragover', at));
  const marked = b.classList.contains('is-drop-target');
  b.dispatchEvent(new DragEvent('drop', at)); a.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  return marked;
})()`;

/** Opens a note from its place in the tree and waits until its text is on the page. */
async function openNote(app, file, words) {
  await app.js(`document.querySelector('#tree .row[data-path="${file}"]:not([data-pinned])').click(), true`);
  return app.until(`(document.querySelector('.cm-content')?.textContent || '').trim().replace(/^#\\s*/, '') === ${JSON.stringify(words)} && !document.getElementById('general-pin').disabled`, 5000);
}

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-pin-groups-'));
  const root = path.join(base, 'Notebook');
  await fsp.mkdir(path.join(root, 'Projects'), { recursive: true });
  for (const [name, text] of [['Welcome.md', '# Welcome\n'], ['Calls.md', '# Calls\n'], ['Budget.md', '# Budget\n'], ['Projects/Fair.md', '# Fair\n']]) await fsp.writeFile(path.join(root, name), text);
  let app;
  try {
    app = await launch({ profile: path.join(base, 'profile'), vault: root });
    await app.until("!!document.querySelector('#tree .row[data-path=\"Calls.md\"]')");
    // Pinned straight through main, oldest first, then read as the window reads them at start.
    for (const p of ['Projects/Fair.md', 'Budget.md', 'Calls.md']) await app.js(`window.integra.pins.set(${JSON.stringify(p)}, true)`);
    await app.page.send('Page.reload');
    await app.until("!!document.querySelector('#tree .pin-head')");
    await app.js("document.querySelector('#tree .row[data-path=\"Budget.md\"]:not([data-pinned])').click(), true");
    await app.until("document.getElementById('pin-note').getAttribute('aria-pressed') === 'true'");
    check('own pins sit under “Pinned”, with a dash where folders have their triangle',
      (await app.js(PINNED)) === '#Pinned Calls Budget Fair —' && (await app.js("getComputedStyle(document.querySelector('#tree .pin-head'), '::before').content")) === '"–"', await app.js(PINNED));

    // --- names ---------------------------------------------------------------------------------------
    await choose(app, "document.querySelector('#tree .pin-head')", 'Rename…');
    check('the label is renamed in place from its menu', await type(app, 'This week') && await app.until(`${PINNED}.startsWith('#This week ')`, 3000), await app.js(PINNED));
    await choose(app, `document.querySelector('${rowSel({ path: 'Calls.md' })}')`, 'Rename pin…');
    check('a pin takes its own name; the note keeps its name below', await type(app, 'Phone list')
      && await app.until(`${PINNED}.includes('Phone list')`, 3000) && await app.js("document.querySelector('#tree .row[data-path=\"Calls.md\"]:not([data-pinned]) .name').textContent === 'Calls'"), await app.js(PINNED));

    // --- groups --------------------------------------------------------------------------------------
    await choose(app, `document.querySelector('${rowSel({ path: 'Budget.md' })}')`, 'Move to group…');
    await delay(200);
    await app.js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith('New group…')).click(), true");
    check('“Move to group…” → “New group…”: the group takes the pin’s place, named in its row', await type(app, 'Money')
      && await app.until(`${PINNED} === '#This week Phone list Money[Budget] Fair —'`, 3000), await app.js(PINNED));
    check('dragging a pin onto a group puts it inside (the group is marked while over it)',
      await app.js(drag(rowSel({ path: 'Projects/Fair.md' }), '#tree .row[data-kind="pin-group"]')) && await app.until(`${PINNED} === '#This week Phone list Money[Fair Budget] —'`, 3000), await app.js(PINNED));
    await app.js(drag(rowSel({ path: 'Calls.md' }), rowSel({ path: 'Budget.md' })));
    check('dragging a pin onto another puts it just above', await app.until(`${PINNED} === '#This week Money[Fair Phone list Budget] —'`, 3000), await app.js(PINNED));
    await app.js("document.querySelector('#tree .row[data-kind=\"pin-group\"]').click(), true");
    check('a click folds the group, as a folder folds', await app.until(`${PINNED} === '#This week Money+[] —'`, 3000), await app.js(PINNED));
    await app.js("document.querySelector('#tree .row[data-kind=\"pin-group\"]').click(), true");
    await app.until(`${PINNED} === '#This week Money[Fair Phone list Budget] —'`, 3000);
    await choose(app, "document.querySelector('#tree .row[data-kind=\"pin-group\"]')", 'New group inside');
    await type(app, 'Receipts');
    await app.until("!!document.querySelector('#tree .row[data-kind=\"pin-group\"][title=\"Receipts\"]')", 3000);
    await app.js(drag(rowSel({ path: 'Budget.md' }), '#tree .row[data-kind="pin-group"][title="Receipts"]'));
    check('groups nest: a group inside a group, indented like a folder inside a folder', await app.until(`${PINNED} === '#This week Money[Receipts[Budget] Fair Phone list] —'`, 3000)
      && await app.js("Number(document.querySelector('#tree .row[data-path=\"Budget.md\"][data-pinned]').style.getPropertyValue('--depth')) === 2"), await app.js(PINNED));
    await app.shot('grouped');

    // --- the status bar's pin: a click goes where pins last went; right-click chooses ----------------
    await openNote(app, 'Welcome.md', 'Welcome');
    const tip = await app.js("document.getElementById('pin-note').title");
    await app.js("document.getElementById('pin-note').click(), true");
    check('a click on the pin puts the note in the group last used (its tooltip says which)', /to Receipts/.test(tip)
      && await app.until(`${PINNED} === '#This week Money[Receipts[Welcome Budget] Fair Phone list] —'`, 3000), `${tip}; ${await app.js(PINNED)}`);
    await app.js(`(() => { const b = document.getElementById('pin-note').getBoundingClientRect();
      document.getElementById('pin-note').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 8, clientY: b.top + 8 })); return true; })()`);
    await app.until("!!document.querySelector('.ex-menu')", 3000);
    const items = await app.js("[...document.querySelectorAll('.ex-menu-item')].map((b) => (b.classList.contains('is-checked') ? '✓' : '') + b.textContent)");
    check('right-click on the pin lists the top and every group, ticked where the note is',
      JSON.stringify(items) === JSON.stringify(['This week', 'This week › Money', '✓This week › Money › Receipts', 'New group…', 'Unpin']), JSON.stringify(items));
    await app.js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent === 'This week › Money').click(), true");
    check('…and choosing one moves it there', await app.until(`${PINNED} === '#This week Money[Welcome Receipts[Budget] Fair Phone list] —'`, 3000), await app.js(PINNED));
    await app.js("document.getElementById('pin-note').click(), true");
    await app.until(`!${PINNED}.includes('Welcome')`, 3000);
    check('unpinned, the pin offers that group next time', /to Money/.test(await app.js("document.getElementById('pin-note').title")), await app.js("document.getElementById('pin-note').title"));

    // --- General Pins in a local vault ----------------------------------------------------------------
    await openNote(app, 'Welcome.md', 'Welcome');
    await app.js("document.getElementById('general-pin').click(), true");
    check('in a local vault the mark pins to General Pins, above one’s own', await app.until(`${PINNED}.startsWith('#General Pins Welcome #This week ')`, 3000), await app.js(PINNED));
    const RED = 'rgb(200, 16, 46)', markColor = "getComputedStyle(document.getElementById('general-pin')).color";
    await openNote(app, 'Calls.md', 'Calls');
    const away = await app.until(`${markColor} !== '${RED}'`, 3000);
    await openNote(app, 'Welcome.md', 'Welcome');
    check('the mark is red while the open note is pinned (grey on another, red again on return)', away && await app.until(`${markColor} === '${RED}'`, 3000));
    await choose(app, "document.querySelector('#tree .pin-head[data-general]')", 'Rename…');
    check('General Pins is renamed in place too, and the mark says the new name',
      await type(app, 'Start here') && await app.until(`${PINNED}.startsWith('#Start here Welcome')`, 3000) && /Start here/.test(await app.js("document.getElementById('general-pin').title")), await app.js(PINNED));

    // --- it all stays -------------------------------------------------------------------------------
    await choose(app, "document.querySelector('#tree .row[data-kind=\"pin-group\"]')", 'Remove group');
    check('“Remove group” keeps its pins, in its place', await app.until(`${PINNED} === '#Start here Welcome #This week Receipts[Budget] Fair Phone list —'`, 3000), await app.js(PINNED));
    const before = await app.js(PINNED);
    await app.page.send('Page.reload');
    await app.until("!!document.querySelector('#tree .pin-head')");
    await delay(600);
    check('after a reload everything is as it was', (await app.js(PINNED)) === before, await app.js(PINNED));
    check('…and the mark is red again on the pinned note', await app.until(`getComputedStyle(document.getElementById('general-pin')).color === 'rgb(200, 16, 46)'`, 5000));
    await app.shot('after-reload');
    check('no renderer errors', !app.errors().length, app.errors().join(' | ').slice(0, 300));
  } catch (error) {
    check('the run finished', false, error.stack?.split('\n').slice(0, 3).join(' ') || String(error));
  } finally {
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    await app?.quit();
    await fsp.rm(base, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
