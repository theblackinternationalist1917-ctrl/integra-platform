#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's Goals pane, end to end, in the real app over CDP — the way a person uses it.
 *
 *   node bench/gui_goals.js [--label <name>]                        offline: the synthetic engine
 *   with_keys.py node bench/gui_goals.js --live [--label <name>]    a real model (DeepSeek)
 *   ANTHROPIC_API_KEY=… node bench/gui_goals.js --live --provider anthropic [--model claude-haiku-5-5]
 *
 * Runs on a throwaway vault and a throwaway profile (so nothing reaches the user's Application
 * Support), with the engine from this repo's source. Checks:
 *   the bulb sits centred; ⇧G opens and closes the pane, and does nothing while typing;
 *   a manual plan: branches, a sub-goal, a date, Done and a note — all on disk;
 *   an AI plan from a vault note and a PDF; a problem set failed, then retaken and passed,
 *   with both attempts kept; the Upcoming list; no renderer errors.
 * Screenshots go to bench/results/gui-goals-<label>/.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const GUI = '/Users/anonymous/Documents/Integra GUI';
const HARNESS = path.resolve(__dirname, '..');
const LIVE = process.argv.includes('--live');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
// A live run's model: DeepSeek by default, or Claude through Anthropic's OpenAI-compatible endpoint
// (the engine speaks chat completions only), Haiku 5.5 unless --model names another.
const PROVIDERS = {
  deepseek: { provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash', verifier: 'rules' },
  anthropic: { provider: 'openai-compatible', base_url: 'https://api.anthropic.com/v1', key_env: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', verifier: 'rules' },
};
const PROVIDER = arg('--provider') || 'deepseek';
if (!PROVIDERS[PROVIDER]) throw new Error(`--provider is one of ${Object.keys(PROVIDERS).join(', ')}`);
const LIVE_ASSISTANT = { ...PROVIDERS[PROVIDER], ...(arg('--model') ? { model: arg('--model') } : {}) };
const LABEL = arg('--label') || (LIVE ? (PROVIDER === 'deepseek' ? 'live' : `live-${LIVE_ASSISTANT.model}`) : 'demo');
const OUT = path.join(HARNESS, 'bench', 'results', `gui-goals-${LABEL}`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const ENZYMES = `# Enzymes\n\nEnzymes are biological catalysts that lower the activation energy of a reaction.\n
The Michaelis constant Km is the substrate concentration at which the rate is half of Vmax.\n
A competitive inhibitor raises the apparent Km and leaves Vmax unchanged.\n`;
const PDF_TEXT = 'Enzyme kinetics. The Michaelis-Menten equation is v = Vmax [S] / (Km + [S]).\nWhen [S] equals Km the rate is Vmax / 2.\nNon-competitive inhibitors lower Vmax and leave Km unchanged.\n';

(async () => {
  if (LIVE && !process.env[LIVE_ASSISTANT.key_env]) throw new Error(`--live needs ${LIVE_ASSISTANT.key_env} in the environment`);
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-goals-'));
  const vault = path.join(scratch, 'vault');
  await fsp.mkdir(vault);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
  await fsp.writeFile(path.join(vault, 'Enzymes.md'), ENZYMES);
  const pdf = path.join(scratch, 'Kinetics.pdf');
  await fsp.writeFile(path.join(scratch, 'k.txt'), PDF_TEXT);
  fs.writeFileSync(pdf, execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', path.join(scratch, 'k.txt')], { stdio: ['ignore', 'pipe', 'ignore'] }));
  const profile = path.join(scratch, 'profile');
  await fsp.mkdir(profile);
  const assistant = LIVE
    ? LIVE_ASSISTANT
    : { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', key_env: 'DEMO_API_KEY', model: 'synthetic-demo', verifier: 'rules' };
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'goals.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'goals', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'goals', keychain]);

  const server = net.createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port; await new Promise((r) => server.close(r));
  const args = ['.', '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + profile, '--remote-debugging-port=' + port];
  if (!LIVE) args.push('--assistant-demo');
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, INTEGRA_ENGINE: engine, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
  let socket;
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = async (method, params = {}) => { const id = ++seq; const r = new Promise((res) => pending.set(id, res)); socket.send(JSON.stringify({ id, method, params })); return (await r).result; };
    const js = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r?.result?.value;
    };
    const until = async (expression, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(expression)) return true; await delay(100); } return false; };
    const shot = async (name) => { await delay(500); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); };
    const click = (sel) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true; })()`);
    const clickText = (sel, text) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
    const type = (sel, value) => js(`(() => { const f = document.querySelector(${JSON.stringify(sel)}); f.focus(); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const shiftG = (targetSel) => js(`(() => { const t = ${targetSel ? `document.querySelector(${JSON.stringify(targetSel)})` : 'document.body'}; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', shiftKey: true, bubbles: true })); return true; })()`);
    const open = () => js("!document.querySelector('section.goals').hidden");
    const planFile = async () => {
      const dir = path.join(profile, 'goals', 'plans');
      const files = await fsp.readdir(dir);
      return Promise.all(files.map(async (f) => JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8'))));
    };
    const walk = function* (nodes) { for (const n of nodes || []) { yield n; yield* walk(n.children); } };

    await until("!!document.querySelector('.cm-content')", 15000);
    await send('Page.enable');
    const rightBefore = await js("getComputedStyle(document.documentElement).getPropertyValue('--right-width').trim()");

    // --- right-click in the file tree (treeMenu.js) ------------------------------------------------
    const treeClick = (sel) => js(`(() => { const t = ${sel}; const r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 8 })); return true; })()`);
    const rowOf = (path) => `[...document.querySelectorAll('#tree .row')].find((r) => r.dataset.path === ${JSON.stringify(path)})`;
    const labels = () => js("[...document.querySelectorAll('.ex-menu-item')].map((b) => b.firstChild.textContent)");
    const choose = (label) => js(`(() => { const b = [...document.querySelectorAll('.ex-menu-item')].find((x) => x.firstChild.textContent === ${JSON.stringify(label)}); b.click(); return true; })()`);
    const renameTo = async (name) => { await until("!!document.querySelector('.tree-rename')"); await js(`(() => { const f = document.querySelector('.tree-rename'); f.value = ${JSON.stringify(name)}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`); await delay(900); };
    await treeClick(rowOf('Welcome.md'));
    const fileItems = await labels();
    check('right-click on a note offers Obsidian\u2019s file actions', ['Open', 'Open in default app', 'Copy link', 'Copy path', 'Rename…', 'Make a copy', 'Move to…', 'Move to Trash'].every((l) => fileItems.includes(l)), fileItems.join(' · '));
    await choose('Make a copy'); await delay(900);
    const copyName = fs.readdirSync(vault).find((f) => f.startsWith('Welcome') && f !== 'Welcome.md');
    check('Make a copy makes one', Boolean(copyName), copyName);
    await treeClick(rowOf(copyName)); await choose('Rename…'); await renameTo('Copy test');
    check('Rename renames in place and keeps .md', fs.existsSync(path.join(vault, 'Copy test.md')) && !fs.existsSync(path.join(vault, copyName)));
    await treeClick("document.querySelector('#tree').parentElement"); 
    const groundItems = await labels();
    check('right-click on empty space offers new note and folder', ['New note', 'New folder', 'Sort by…'].every((l) => groundItems.includes(l)), groundItems.join(' · '));
    await choose('New folder'); await renameTo('Archive');
    check('New folder, named in place', fs.existsSync(path.join(vault, 'Archive')));
    await treeClick(rowOf('Archive'));
    const folderItems = await labels();
    check('right-click on a folder offers new note, rename, move and trash', ['New note', 'New folder', 'Rename…', 'Move to…', 'Move to Trash'].every((l) => folderItems.includes(l)), folderItems.join(' · '));
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
    await treeClick(rowOf('Copy test.md')); await choose('Move to…'); await delay(200); await choose('Archive'); await delay(900);
    check('Move to… moves into the chosen folder', fs.existsSync(path.join(vault, 'Archive', 'Copy test.md')));
    await js(`(() => { const r = [...document.querySelectorAll('#tree .row')].find((x) => x.dataset.path === 'Archive'); if (r.dataset.collapsed === 'true') r.click(); return true; })()`); await delay(400);
    await treeClick(rowOf('Archive/Copy test.md')); await choose('Move to Trash'); await delay(900);
    check('Move to Trash removes it', !fs.existsSync(path.join(vault, 'Archive', 'Copy test.md')));

    // --- the bulb and the key -------------------------------------------------------------------
    const geo = await js(`(() => { const b = document.getElementById('toggle-goals').getBoundingClientRect(); return { mid: b.left + b.width / 2, win: innerWidth / 2, drag: getComputedStyle(document.getElementById('toggle-goals')).webkitAppRegion }; })()`);
    check('the bulb is centred in the title bar and clickable', Math.abs(geo.mid - geo.win) < 2 && geo.drag === 'no-drag', JSON.stringify(geo));
    await shiftG('.cm-content');
    await delay(300);
    check('⇧G while typing in a note does not open Goals', !(await open()));
    await shiftG();
    await until("!document.querySelector('section.goals').hidden");
    check('⇧G opens Goals, the bulb lights, the crumb says Goals',
      (await open()) && await js("document.getElementById('toggle-goals').classList.contains('is-on') && document.getElementById('crumb').textContent === 'Goals'"));
    await until("!!document.querySelector('.gh-invite')");
    await shot('01-invite');

    // --- a plan by hand ---------------------------------------------------------------------------
    // A canvas opens empty and named "Untitled canvas", its name ready to type over; the plan is
    // then built in the outline beside it — each goal named where it appears — and a goal opens
    // in the drawer with a double-click.
    await clickText('.gh-invite button', 'Start a canvas');
    await until("document.querySelector('.gv-title')?.value === 'Untitled canvas'");
    await type('.gv-title', 'Move to Leeds');
    await js("document.querySelector('.gv-title').blur(); true");
    if (!await js("document.querySelector('.gv-map').classList.contains('has-outline')")) await click('.gm-outline-toggle');
    const row = (title) => `[...document.querySelectorAll('.go-row')].find((r) => r.querySelector('.go-name')?.textContent === ${JSON.stringify(title)})`;
    const nameInPlace = async (text) => {
      await until("document.activeElement?.classList.contains('go-rename')");
      await js(`(() => { const f = document.activeElement; f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input', { bubbles: true }));
        f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
      await until(`!!${row(text)}`);
    };
    for (const branch of ['Housing', 'Work']) { await click('.go-new'); await nameInPlace(branch); }
    check('a canvas is built from the outline, each goal named in place', await js("document.querySelectorAll('.gm-node').length === 2 && document.querySelectorAll('.go-row').length === 2 && document.querySelector('.gd').hidden"));
    await js(`(() => { ${row('Housing')}.querySelector('.go-add').click(); return true; })()`);
    await nameInPlace('Find a flat');
    await until("document.querySelectorAll('.gm-node').length === 3");
    await delay(500);
    // A real double-click on the goal on the canvas opens it.
    const openGoal = async (title) => {
      const at = await js(`(() => { const n = [...document.querySelectorAll('.gm-node')].find((x) => x.querySelector('.gm-label').textContent === ${JSON.stringify(title)}).querySelector('.gm-hit').getBoundingClientRect(); return { x: n.x + n.width / 2, y: n.y + n.height / 2 }; })()`);
      for (const [type, clickCount] of [['mousePressed', 1], ['mouseReleased', 1], ['mousePressed', 2], ['mouseReleased', 2]])
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount, buttons: type === 'mousePressed' ? 1 : 0 });
    };
    await openGoal('Find a flat');
    await until("document.querySelector('.gd-title')?.value === 'Find a flat'");
    const tomorrow = new Date(Date.now() + 86400000); const day = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    await type('.gd-date', day);
    await clickText('.gd-state', 'Done');
    await delay(200);
    await type('.gd-note', 'Two viewings on Hyde Park Road; the second was better.');
    check('the drawer says a change is waiting, then that it is saved', await js("document.querySelector('.gd-saved').dataset.state === 'unsaved'")
      && await until("document.querySelector('.gd-saved').dataset.state === 'saved'", 3000));
    await delay(400);
    await type('.gd-area:not(.gd-note)', 'Keys in hand.');
    await clickText('.gd-save', 'Save');
    await delay(700);
    check('Save saves and closes the drawer', await js("document.querySelector('.gd').hidden"));
    await openGoal('Find a flat');
    await until("document.querySelector('.gd-title')?.value === 'Find a flat'");
    const manual = (await planFile()).find((p) => p.title === 'Move to Leeds');
    const flat = manual && [...walk(manual.children)].find((n) => n.title === 'Find a flat');
    check('a sub-goal, its date, Done, its note and details are saved', flat && flat.due === day && flat.status === 'done' && flat.completedAt && flat.note.startsWith('Two viewings') && flat.detail === 'Keys in hand.', JSON.stringify(flat && { due: flat.due, status: flat.status, note: flat.note }));
    check('the map marks it done', await js("[...document.querySelectorAll('.gm-node')].some((n) => n.textContent.includes('Find a flat') && n.classList.contains('is-done'))"));
    await shot('02-manual-map');

    // --- right-click, materials, dragging from the file tree -------------------------------------
    const nodeSel = (title) => `[...document.querySelectorAll('.gm-node')].find((n) => n.querySelector('.gm-label').textContent === ${JSON.stringify(title)})`;
    const rightClick = (expr) => js(`(() => { const t = ${expr}; const r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 20 })); return true; })()`);
    const menuItem = (label) => clickText('.ex-menu-item', label);
    await rightClick(`${nodeSel('Work')}.querySelector('.gm-hit')`);
    await until("!!document.querySelector('.ex-menu')");
    const items = await js("[...document.querySelectorAll('.ex-menu-item')].map((b) => b.textContent)");
    check('right-click on a goal offers its actions', ['Add sub-goal', 'Add next step', 'Rename', 'Mark done', 'Attach files…', 'Delete…'].every((l) => items.some((t) => t.startsWith(l))) && !items.some((t) => t.startsWith('Due')), items.length + ' items');
    await rightClick(`${nodeSel('Work')}.querySelector('.gm-hit')`);
    await menuItem('Mark done');
    await delay(1200);
    const work = [...walk((await planFile()).find((p) => p.title === 'Move to Leeds').children)].find((n) => n.title === 'Work');
    check('its menu marks it done', work.status === 'done', JSON.stringify({ status: work.status }));
    check('a manual plan offers no problem sets', await js("![...document.querySelectorAll('.gd-sub')].some((h) => h.textContent === 'Problem set')"));

    // The file tree says which file is being dragged…
    const dragged = await js(`(() => { const row = [...document.querySelectorAll('#tree .row')].find((r) => r.title === 'Enzymes.md'); const dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true })); return dt.getData('application/x-integra-paths'); })()`);
    check('a note dragged from the file tree carries its path', dragged === '["Enzymes.md"]', dragged);
    // …and dropping it on a goal attaches it; on open ground, makes it a goal.
    const drop = (expr) => js(`(() => { const t = ${expr}; const dt = new DataTransfer(); dt.setData('application/x-integra-paths', '["Enzymes.md"]');
      t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
    await drop(`${nodeSel('Housing')}.querySelector('.gm-hit')`);
    await delay(1200);
    const housing = [...walk((await planFile()).find((p) => p.title === 'Move to Leeds').children)].find((n) => n.title === 'Housing');
    check('a note dropped on a goal is attached as material', housing.materials?.[0]?.path === 'Enzymes.md' && await js(`!!${nodeSel('Housing')}.querySelector('.gm-clip')`));
    await js("document.querySelector('.gd-close')?.click()");
    await delay(300);
    await drop("document.querySelector('.gm-viewport')");
    await delay(1200);
    const grown = (await planFile()).find((p) => p.title === 'Move to Leeds');
    check('a note dropped on open ground becomes a goal with it attached', grown.children.some((n) => n.title === 'Enzymes' && n.materials?.[0]?.path === 'Enzymes.md'));
    // Files from Finder. A real OS drop cannot be synthesised here (CDP's drag reaches Electron's
    // page as nothing), so this drives the page's route with a File that has no disk path: nothing
    // is attached, and the goal the drop would have made is taken back out rather than left empty.
    const goalsBefore = (await planFile()).find((p) => p.title === 'Move to Leeds').children.length;
    await js(`(() => { const t = document.querySelector('.gm-viewport'); const dt = new DataTransfer(); dt.items.add(new File(['x'], 'Loose.pdf'));
      t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
    await delay(1500);
    check('a Finder drop takes the file route, and an unreadable one leaves no empty goal behind',
      (await planFile()).find((p) => p.title === 'Move to Leeds').children.length === goalsBefore
      && await js("document.querySelector('.gv-toast').textContent.includes('could not be attached')"));
    await js(`${nodeSel('Housing')}.querySelector('.gm-hit').click()`);
    await until("!!document.querySelector('.gm-item-open')");
    check('Materials attaches with a button, not a text field', await js("!!document.querySelector('.gd-materials .gm-attach-btn') && !document.querySelector('.gd-materials input')"));
    await shot('02b-materials');
    await click('.gm-item-open');
    await delay(900);
    check('opening a material opens the note beside Goals', (await open()) && await js("document.querySelector('.center').classList.contains('is-split') && document.getElementById('crumb').textContent === 'Enzymes.md' && getComputedStyle(document.getElementById('editor-host')).display !== 'none'"));
    await shot('02d-split');
    const widths = await js("(() => { const g = document.querySelector('section.goals').getBoundingClientRect(); const e = document.getElementById('editor-host').getBoundingClientRect(); return { goals: Math.round(g.width), note: Math.round(e.width), overlap: g.right > e.left }; })()");
    check('Goals and the note get about half each, the assistant folded away', Math.abs(widths.goals - widths.note) < 40 && !widths.overlap
      && await js("document.getElementById('panel-right').dataset.open === 'false'"), JSON.stringify(widths));
    await js(`(() => { const row = [...document.querySelectorAll('#tree .row')].find((r) => r.title === 'Welcome.md'); row.click(); return true; })()`);
    await delay(700);
    check('a note opened from the file tree also opens beside Goals', (await open()) && await js("document.querySelector('.center').classList.contains('is-split') && document.getElementById('crumb').textContent === 'Welcome.md'"));
    await click('.goals-split-close');
    await delay(700);
    check('closing the note gives Goals the whole width again, and the assistant back', (await open()) && await js("!document.querySelector('.center').classList.contains('is-split') && getComputedStyle(document.getElementById('editor-host')).display === 'none' && document.getElementById('panel-right').dataset.open === 'true'"));
    // The assistant beside Goals: half each, side panel or expanded; the expanded divider drags.
    const cols = () => js("(() => { const c = document.querySelector('.center').getBoundingClientRect().width; const a = document.getElementById('panel-right').getBoundingClientRect().width; return { goals: Math.round(c), assistant: Math.round(a) }; })()");
    await js("document.getElementById('toggle-right').click(); true"); await delay(500);
    await js("document.getElementById('toggle-right').click(); true"); await delay(700);
    const side = await cols();
    check('the assistant opened beside Goals takes about half', Math.abs(side.goals - side.assistant) < 40, JSON.stringify(side));
    await click('#assistant-expand'); await delay(900);
    const wideCols = await cols();
    check('expanded beside Goals, the two are about half each', Math.abs(wideCols.goals - wideCols.assistant) < 40, JSON.stringify(wideCols));
    const widened = await js(`(async () => { const h = document.getElementById('resize-right'); const r = h.getBoundingClientRect(); const y = r.top + 200;
      h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.left, clientY: y }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.left - 120, clientY: y }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: r.left - 120, clientY: y }));
      await new Promise((ok) => setTimeout(ok, 300)); return Math.round(document.querySelector('.center').getBoundingClientRect().width); })()`);
    check('expanded, dragging the divider widens Goals', widened > wideCols.goals + 80, `${wideCols.goals} → ${widened}`);
    await click('#assistant-expand'); await delay(900);
    await shiftG(); await delay(500);
    check('leaving Goals gives the assistant its usual width back', await js(`getComputedStyle(document.documentElement).getPropertyValue('--right-width').trim() === ${JSON.stringify(rightBefore)}`), rightBefore);
    await shiftG(); await until("!document.querySelector('section.goals').hidden");
    await js(`(() => { const row = [...document.querySelectorAll('#tree .row')].find((r) => r.title === 'Enzymes.md'); row.click(); return true; })()`);
    await delay(700);
    await shiftG();
    await delay(600);
    check('closing Goals while side by side leaves the note full width', !(await open()) && await js("!document.querySelector('.center').classList.contains('is-split') && document.getElementById('crumb').textContent === 'Enzymes.md'"));

    // The assistant takes notes the same way.
    await js(`(() => { const t = document.getElementById('prompt'); const dt = new DataTransfer(); dt.setData('application/x-integra-paths', '["Enzymes.md", "Diagram.png"]');
      t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
    check('a note dropped on the assistant is attached, a non-note left out', await until("[...document.querySelectorAll('.attach-chips .gw-chip')].map((c) => c.textContent).join() === 'Enzymes×'", 3000));
    await js("window.__turns = []; window.integra.assistant.onEvent((e) => { if (e.type === 'turn_started') window.__turns.push(e.message); }); true");
    await js(`(() => { const p = document.getElementById('prompt'); p.value = 'What does Km mean?'; p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    await until('window.__turns.length > 0');
    const asked = await js('window.__turns[0]');
    check('the question goes out naming the note to read; the chat shows it as typed', asked.startsWith('Attached notes') && asked.includes('- Enzymes.md') && asked.endsWith('What does Km mean?')
      && await js("[...document.querySelectorAll('.msg[data-from=\"you\"]')].pop().textContent.startsWith('What does Km mean?')"));
    await shot('02c-assistant');
    await until("!document.querySelector('#send')?.dataset.state || document.querySelector('#send').dataset.state === 'send'", 20000);

    await shiftG();
    await until("!document.querySelector('section.goals').hidden");
    check('reopening returns to the plan that was open', await js("document.querySelector('.gv-title').value === 'Move to Leeds'"));

    // --- a plan with AI -------------------------------------------------------------------------------
    await clickText('.gv-tab', 'Plans');
    await until("!!document.querySelector('.gh-draft')");
    await click('.gh-draft');
    await until("!!document.querySelector('.gw-tab')");
    await until("!!document.querySelector('.gw-search')", 5000);
    check('the AI way is offered when a provider is set up', await js("!!document.querySelector('.gw-search')"));
    await type('.gw-form textarea.gw-input', 'Understand enzyme kinetics well enough for my biochemistry midterm in three weeks');
    await type('.gw-search', 'Enzy');
    await until("!!document.querySelector('.gw-result')");
    await click('.gw-result');
    const doc = await send('DOM.getDocument');
    const input = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '.gw-drop input[type=file]' });
    await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [pdf] });
    await until("[...document.querySelectorAll('.gw-chip')].some((c) => c.textContent.includes('Kinetics.pdf'))", 15000);
    const chips = await js("[...document.querySelectorAll('.gw-chip')].map((c) => c.textContent)");
    check('a vault note and a PDF are taken as material', chips.some((c) => c.includes('Enzymes')) && chips.some((c) => c.includes('Kinetics.pdf')) && !chips.some((c) => /no text|larger/.test(c)), JSON.stringify(chips));
    await js("(() => { const s = [...document.querySelectorAll('.gw-select')][0]; s.value = '30'; s.dispatchEvent(new Event('change')); return true; })()");
    await shot('03-wizard');
    const started = Date.now();
    await clickText('.gw-form button', 'Draft the plan');
    const drafted = await until("!document.querySelector('.gw-card') && document.querySelectorAll('.gm-node').length > 3", LIVE ? 300000 : 30000);
    const aiPlan = (await planFile()).find((p) => p.mode === 'ai');
    const all = aiPlan ? [...walk(aiPlan.children)] : [];
    check('an AI plan is drafted and drawn', drafted && aiPlan, `${((Date.now() - started) / 1000).toFixed(1)} s, "${aiPlan?.title}", ${aiPlan?.children.length} branches, ${all.length} goals`);
    const dated = aiPlan ? [...walk(aiPlan.children.flatMap((b) => b.children))] : [];
    check('its goals carry dates within the time frame', dated.length && dated.every((n) => n.due && new Date(n.due) - Date.now() < 32 * 86400000), `${dated.length} goals under the branches`);
    const material = aiPlan && JSON.parse(await fsp.readFile(path.join(profile, 'goals', 'material', `${aiPlan.id}.json`), 'utf8'));
    check('the PDF was read as text and kept for problem sets', material?.some((s) => s.name === 'Kinetics.pdf' && s.text.includes('Michaelis')));
    await shot('04-ai-map');

    // --- a problem set: fail, then retake and pass ------------------------------------------------------
    let setNode = all.find((n) => n.kind === 'problems');
    if (!setNode) setNode = all.find((n) => !(n.children || []).length);
    check('the plan has a goal to test with questions', setNode, setNode ? `${setNode.kind}: ${setNode.title}` : 'none');
    const pick = `[...document.querySelectorAll('.gm-node')].find((n) => n.dataset.id === ${JSON.stringify(setNode.id)})`;
    await js(`(() => { let n = ${pick}; if (!n) return false; n.querySelector('.gm-hit').click(); return true; })()`);
    await until("!!document.querySelector('.gd-section .g-primary')");
    await js("(() => { const b = document.querySelector('.gd-section .g-primary'); b.click(); return b.textContent; })()");
    const quizOpen = await until("!!document.querySelector('.gq-card')", LIVE ? 240000 : 30000);
    check('a problem set is written and opens', quizOpen);
    await shot('05-question');
    const total = await js("document.querySelectorAll('.gq-dot').length");
    await js(`(() => { document.querySelectorAll('.gq-dot')[${total - 1}].click(); return true; })()`);
    await delay(300);
    await clickText('.gq-foot .g-primary', 'Submit');
    await until("!!document.querySelector('.gq-verdict')", LIVE ? 120000 : 20000);
    check('an empty attempt is not passed', await js("document.querySelector('.gq-verdict').textContent === 'Not passed'"));
    await shot('06-failed');
    await clickText('.gq-back', 'Back to the map');
    await delay(600);
    check('the goal is marked failed on the map', await js(`${pick}.classList.contains('is-failed')`));

    await js(`(() => { ${pick}.querySelector('.gm-hit').click(); return true; })()`);
    await until("[...document.querySelectorAll('.gd-section .g-primary')].some((b) => b.textContent.includes('Retake'))");
    await clickText('.gd-section .g-primary', 'Retake');
    await until("!!document.querySelector('.gq-card')", LIVE ? 240000 : 30000);
    // The key, read from the store on disk — the page never has it.
    const key = [...walk((await planFile()).find((p) => p.id === aiPlan.id).children)].find((n) => n.id === setNode.id).set.problems;
    check('the page does not hold the key while the set is open', await js(`window.integra.goals.list().then((plans) => {
      const stack = [...plans.find((p) => p.id === ${JSON.stringify(aiPlan.id)}).children];
      while (stack.length) { const n = stack.shift(); if (n.id === ${JSON.stringify(setNode.id)}) return n.set.problems.length > 0 && n.set.problems.every((q) => !('answer' in q) && !('explanation' in q)); stack.push(...n.children); }
      return false; })`));
    for (let i = 0; i < key.length; i++) {
      const p = key[i];
      if (p.type === 'choice') await js(`document.querySelectorAll('.gq-choice')[${p.answer}].click()`);
      else await type('.gq-answer', String(p.answer));
      await delay(150);
      if (i < key.length - 1) await clickText('.gq-foot .g-primary', 'Next');
      await delay(350);
    }
    await clickText('.gq-foot .g-primary', 'Submit');
    await until("!!document.querySelector('.gq-verdict')", LIVE ? 120000 : 20000);
    const verdict = await js("document.querySelector('.gq-verdict').textContent");
    check('the retake with the right answers passes', verdict === 'Passed', verdict);
    await shot('07-passed');
    const graded = [...walk((await planFile()).find((p) => p.id === aiPlan.id).children)].find((n) => n.id === setNode.id);
    check('the goal is done, with both attempts on record', graded.status === 'done' && graded.attempts.length === 2 && !graded.attempts[0].pass && graded.attempts[1].pass,
      JSON.stringify(graded.attempts.map((a) => ({ score: a.score, total: a.total, pass: a.pass }))));
    await clickText('.gq-back', 'Back to the map');
    await delay(500);

    // --- a plan ready offline: every set written now, a spare for the retake ------------------------
    await clickText('.gv-tab', 'Plans');
    await until("!!document.querySelector('.gh-draft')");
    await click('.gh-draft');
    await until("!!document.querySelector('.gw-format')");
    check('the wizard offers the two problem-set formats', await js("[...document.querySelectorAll('.gw-format-opt strong')].map((s) => s.textContent).join('|') === 'Written as you go|Ready offline'"));
    await type('.gw-form textarea.gw-input', 'Revise enzyme kinetics for a closed-book exam, working offline');
    await clickText('.gw-format-opt', 'Ready offline');
    await shot('07b-offline-wizard');
    await clickText('.gw-form button', 'Draft the plan');
    await until("!document.querySelector('.gw-card')", LIVE ? 600000 : 60000);
    const offlinePlan = (await planFile()).find((p) => p.offline);
    const setGoals = offlinePlan ? [...walk(offlinePlan.children)].filter((n) => n.kind === 'problems') : [];
    check('an offline plan has every set written, each with a spare, and no written answers',
      setGoals.length > 0 && setGoals.every((n) => n.set && n.spare && [...n.set.problems, ...n.spare.problems].every((q) => q.type !== 'short')),
      `${setGoals.length} sets`);
    const og = setGoals[0];
    await js(`(() => { const n = [...document.querySelectorAll('.gm-node')].find((x) => x.dataset.id === ${JSON.stringify(og.id)}); n.querySelector('.gm-hit').click(); return true; })()`);
    await until("[...document.querySelectorAll('.gd-section .g-primary')].some((b) => b.textContent.startsWith('Start'))");
    await clickText('.gd-section .g-primary', 'Start');
    await until("!!document.querySelector('.gq-card')");
    const n = await js("document.querySelectorAll('.gq-dot').length");
    await js(`(() => { document.querySelectorAll('.gq-dot')[${n - 1}].click(); return true; })()`);
    await delay(300);
    await clickText('.gq-foot .g-primary', 'Submit');
    await until("!!document.querySelector('.gq-verdict')", 20000);
    await clickText('.gq-back', 'Back to the map');
    await delay(600);
    await js(`(() => { const n = [...document.querySelectorAll('.gm-node')].find((x) => x.dataset.id === ${JSON.stringify(og.id)}); n.querySelector('.gm-hit').click(); return true; })()`);
    check('a failed offline set offers a retake that is already written', await until("[...document.querySelectorAll('.gd-section .g-primary')].some((b) => b.textContent === 'Retake · ready offline')", 5000));
    await clickText('.gd-section .g-primary', 'Retake');
    check('the retake opens straight away from the spare', await until("!!document.querySelector('.gq-card')", 3000));
    const spareUsed = [...walk((await planFile()).find((p) => p.id === offlinePlan.id).children)].find((x) => x.id === og.id);
    const firstAsked = spareUsed.attempts[0].problems.map((q) => q.prompt);
    check('the spare became the set', !spareUsed.spare && spareUsed.set.problems.length > 0,
      LIVE ? `${spareUsed.set.problems.filter((q) => firstAsked.includes(q.prompt)).length} of ${spareUsed.set.problems.length} questions repeated` : 'synthetic engine repeats by design');
    await js("document.querySelector('.gq-head .g-btn')?.click()");
    await delay(400);

    // --- upcoming, both themes ------------------------------------------------------------------------
    await clickText('.gv-tab', 'Upcoming');
    await until("document.querySelectorAll('.ga-row').length > 0");
    check('Upcoming lists open dated goals across plans', await js("document.querySelectorAll('.ga-row').length > 0"));
    await js(`(() => { const r = document.querySelector('.ga-row'); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 })); return true; })()`);
    await until("!!document.querySelector('.ex-menu')");
    const rowItems = await js("[...document.querySelectorAll('.ex-menu-item')].map((b) => b.textContent)");
    check('Upcoming\u2019s menu has no push-back options', rowItems.length && !rowItems.some((t) => /push back/i.test(t)), JSON.stringify(rowItems));
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
    await shot('08-upcoming-paper');
    await js("document.documentElement.setAttribute('data-palette', 'dark')");
    await shot('09-upcoming-dark');
    await clickText('.gv-tab', 'Map');
    await shot('10-map-dark');
    const errors = output.split('\n').filter((l) => /\[renderer:(error|warning)\]/.test(l));
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    socket?.close();
    try { process.kill(-child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-goals-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
