#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's shared-vault chat, live: two real app instances, a real (local) HyperDHT, the real UI.
 *
 *   node bench/gui_chat.js [--label <name>]   the checks, then both apps quit
 *   node bench/gui_chat.js --keep             the checks, then both stay open to chat by hand
 *   node bench/gui_chat.js --say "text"       (while kept) the second app sends text through its composer
 *   node bench/gui_chat.js --read             (while kept) the chat as the second app shows it
 *   node bench/gui_chat.js --stop             (while kept) quit both
 *
 * Alice shares a throwaway vault; Claude joins from the launcher with her invite. Then: the Chat
 * button only in a shared vault, a message each way through the page's composer, the unread dot,
 * names and Markdown, Shift+Enter for a new line, and the composer read only in lockdown. Then
 * groups: one made with both and one without the member, a group message kept out of Everyone,
 * the member taken out again; the chat expanded; a picture chosen and seen by the other; and Resync now.
 *
 * Throwaway vaults and profiles only, never the user's. The DHT is a testnet on 127.0.0.1. Keys use
 * Chromium's mock keychain. The invite is caught in Alice's main process, so the clipboard is untouched.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const flag = (name) => process.argv.includes(name);
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-chat-${LABEL}`);
const LIVE = path.join(__dirname, 'results', 'gui-chat-live.json');
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launch(name, { profile, vault = null, env }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', ...(vault ? ['--vault', vault, '--open', 'Welcome.md'] : []), '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...env } });
  const app = { name, child, output: '', port };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  if (!main) throw new Error(`${name}: the app never appeared`);
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => {
    const { dialog, clipboard } = process.mainModule.require('electron');
    globalThis.__answers = { response: 1 }; globalThis.__clip = '';
    dialog.showMessageBox = async () => ({ response: __answers.response });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: __answers.save });
    clipboard.writeText = (text) => { globalThis.__clip = text; };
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
  app.shot = async (file) => { await delay(400); const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

// --- the chat, through the page --------------------------------------------------------------------

const BUTTON = "document.getElementById('view-chat')";
const openChat = async (app) => { await app.js(`${BUTTON}.getAttribute('aria-pressed') === 'true' || (${BUTTON}.click(), true)`); return app.until("!!document.querySelector('.activity:not([hidden]) .ct-input')"); };
const say = async (app, text) => {
  await app.js(`(() => { const i = document.querySelector('.ct-input'); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); return true; })()`);
  await app.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await app.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};
const shown = (app) => app.js(`[...document.querySelectorAll('.ct-group')].map((g) => ({ name: g.querySelector('.ct-name').textContent, color: g.style.getPropertyValue('--member'), texts: [...g.querySelectorAll('.ct-text')].map((t) => t.textContent) }))`);
const hasMessage = (who, text) => `[...document.querySelectorAll('.ct-group')].some((g) => g.querySelector('.ct-name').textContent === ${JSON.stringify(who)} && [...g.querySelectorAll('.ct-text')].some((t) => t.textContent === ${JSON.stringify(text)}))`;

// --- a kept session: --say, --read, --stop ---------------------------------------------------------

async function kept() {
  const live = JSON.parse(await fsp.readFile(LIVE, 'utf8').catch(() => 'null'));
  if (!live) { console.error('No kept chat session; run with --keep first.'); process.exit(2); }
  if (flag('--stop')) { try { process.kill(live.pid, 'SIGTERM'); } catch { /* gone */ } console.log('stopping'); return; }
  const page = (await (await fetch(`http://127.0.0.1:${live.port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/index.html'));
  const app = { page: await session(page.webSocketDebuggerUrl) };
  app.js = (e) => app.page.js(e);
  app.until = async (e, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(e).catch(() => false)) return true; await delay(100); } return false; };
  await openChat(app);
  if (arg('--say')) { await say(app, arg('--say')); await app.until(hasMessage('You', arg('--say').trim()), 5000); }
  for (const g of await shown(app)) for (const t of g.texts) console.log(`${g.name}: ${t}`);
  app.page.close();
}

// --- the run ---------------------------------------------------------------------------------------

async function run() {
  await fsp.mkdir(OUT, { recursive: true });
  const free = Number(/free percentage: (\d+)%/.exec(execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8' }))?.[1] || 0);
  if (free < 15) { console.error(`Only ${free}% memory free; close some apps and run again.`); process.exit(2); }
  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-chat-bench-'));
  const aRoot = path.join(base, 'Reading group'), bRoot = path.join(base, 'Claude', 'Reading group');
  await fsp.mkdir(aRoot, { recursive: true }); await fsp.mkdir(path.dirname(bRoot), { recursive: true });
  await fsp.writeFile(path.join(aRoot, 'Welcome.md'), '# Welcome\n\nThis week: chapter one.\n');
  const apps = [];
  const stop = async () => { for (const app of apps) await app.quit(); await testnet.destroy(); await fsp.rm(base, { recursive: true, force: true }); await fsp.rm(LIVE, { force: true }); };
  try {
    const alice = await launch('alice', { profile: path.join(base, 'alice-profile'), vault: aRoot, env });
    apps.push(alice);
    await alice.attach('index.html');
    await alice.until("!document.getElementById('share-area').hidden");
    check('a vault that is not shared has no Chat button', await alice.until(`${BUTTON}.classList.contains('is-away') && getComputedStyle(${BUTTON}).visibility === 'hidden'`, 5000));
    await alice.js("window.integra.collab.share('Alice')");
    check('sharing the vault shows the Chat button', await alice.until(`!${BUTTON}.classList.contains('is-away')`, 20000));
    await alice.js('window.integra.collab.invite()');
    const invite = await alice.main.js('globalThis.__clip');

    const claude = await launch('claude', { profile: path.join(base, 'claude-profile'), env });
    apps.push(claude);
    await claude.attach('launch.html');
    await claude.until("document.body.dataset.view === 'home'");
    await claude.answer({ save: bRoot });
    await claude.js("document.getElementById('join').click()");
    await claude.js(`(() => { const t = document.getElementById('join-invite'); t.value = ${JSON.stringify(invite)}; t.dispatchEvent(new Event('input')); return true; })()`);
    await claude.until("document.getElementById('join-preview').textContent.includes('Reading group')");
    await claude.js("(() => { document.getElementById('join-alias').value = 'Claude'; document.getElementById('join-form').requestSubmit(); return true; })()");
    await claude.attach('index.html');
    check('a member who joined has the Chat button too', await claude.until(`!${BUTTON}.classList.contains('is-away')`, 30000));
    await alice.until("(document.querySelector('.share-people')?.children.length || 0) > 0 || true");

    // --- a message each way --------------------------------------------------------------------------
    await openChat(alice);
    check('an empty chat says how messages travel', await alice.until("document.querySelector('.ct-empty')?.textContent.includes('online at the same time')"));
    await alice.until("!document.querySelector('.ct-input').disabled", 30000);
    await say(alice, 'Has everyone read **chapter one**?');
    check('Enter sends: the message shows under You', await alice.until(hasMessage('You', 'Has everyone read chapter one?'), 5000));
    check('Markdown is drawn, as elements', await alice.js("!!document.querySelector('.ct-text strong')"));
    const t0 = Date.now();
    check('the member’s Chat button shows an unread dot', await claude.until(`${BUTTON}.classList.contains('has-unread')`, 30000), `${Date.now() - t0} ms`);
    await openChat(claude);
    check('the member sees it under Alice, in her colour', await claude.until(hasMessage('Alice', 'Has everyone read chapter one?')) && (await shown(claude))[0]?.color?.startsWith('#'));
    check('opening the chat clears the dot', !(await claude.js(`${BUTTON}.classList.contains('has-unread')`)));
    await claude.until("!document.querySelector('.ct-input').disabled");
    const t1 = Date.now();
    await say(claude, 'Yes — the argument is in section two.');
    check('a reply arrives in the open chat', await alice.until(hasMessage('Claude', 'Yes — the argument is in section two.'), 15000), `${Date.now() - t1} ms`);
    await alice.js("(() => { const i = document.querySelector('.ct-input'); i.focus(); i.value = 'first line'; i.dispatchEvent(new Event('input')); return true; })()");
    await alice.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: '\r' });
    check('Shift+Enter is a new line, not a send', (await alice.js("document.querySelector('.ct-input').value")).startsWith('first line') && !(await alice.js(hasMessage('You', 'first line'))));
    await alice.js("(() => { const i = document.querySelector('.ct-input'); i.value = ''; i.dispatchEvent(new Event('input')); return true; })()");
    await alice.shot('alice-chat'); await claude.shot('claude-chat');

    // --- lockdown -------------------------------------------------------------------------------------
    await alice.js('window.integra.collab.setLocked(true)');
    check('in lockdown the member’s composer is read only, saying why', await claude.until("document.querySelector('.ct-input').disabled && /locked/.test(document.querySelector('.ct-note').textContent)", 30000));
    await alice.js('window.integra.collab.setLocked(false)');
    check('lifting it lets them write again, the conversation kept', await claude.until("!document.querySelector('.ct-input').disabled", 30000) && await claude.js(hasMessage('Alice', 'Has everyone read chapter one?')));

    // --- groups: a chat of their own (chatGroups.js) ------------------------------------------------------
    // One row over the chat — "‹ name" — slides to the list of groups; + there (administrators) makes one.
    const shownRoom = "document.querySelector('.ct-nav-room .ct-nav-title')?.textContent";
    const row = (name) => `[...document.querySelectorAll('.ct-room')].find((r) => r.querySelector('.ct-room-name').textContent === ${JSON.stringify(name)})`;
    const toList = async (app) => { if (!(await app.js("!!document.querySelector('.ct-nav-list')"))) await app.js("document.querySelector('.ct-nav-room')?.click()"); return app.until("!!document.querySelector('.ct-nav-list')", 5000); };
    const openRoom = async (app, name) => { await toList(app); await app.until(`!!${row(name)}`, 30000); await app.js(`${row(name)}.click()`); return app.until(`${shownRoom} === ${JSON.stringify(name)}`, 5000); };
    check('the creator’s chat has the arrow to the groups; a member with none has no extra row', await alice.until("!!document.querySelector('.ct-nav-room')") && !(await claude.js("!!document.querySelector('.ct-nav')")));
    check('the list of groups has a + for the creator', await toList(alice) && await alice.js("!!document.querySelector('.ct-nav-add')"));
    const makeGroup = async (name, people) => {
      await toList(alice);
      await alice.js("document.querySelector('.ct-nav-add').click()");
      await alice.until("!!document.querySelector('.ct-editor-name')");
      await alice.js(`(() => {
        const field = document.querySelector('.ct-editor-name'); field.value = ${JSON.stringify(name)}; field.dispatchEvent(new Event('input'));
        for (const row of document.querySelectorAll('.ct-person')) {
          const box = row.querySelector('input'); const want = ${JSON.stringify(people)}.includes(row.querySelector('.ct-person-name').textContent);
          if (!box.disabled && box.checked !== want) box.click();
        }
        document.querySelector('.ct-editor').requestSubmit(); return true; })()`);
      return alice.until(`${shownRoom} === ${JSON.stringify(name)}`, 10000);
    };
    check('making a group opens its chat, named with a lock over it', await makeGroup('Editors', ['Alice', 'Claude']) && await alice.js("!!document.querySelector('.ct-nav-room .ct-lock')"));
    check('the empty group chat just says so', await alice.until("document.querySelector('.ct-empty')?.textContent === 'No messages yet'"));
    check('a member of the group gets the arrow, and the group in the list', await claude.until("!!document.querySelector('.ct-nav-room')", 30000) && await toList(claude) && await claude.until(`!!${row('Editors')} && !${row('Editors')}.classList.contains('is-closed')`, 30000));
    await makeGroup('Organisers', ['Alice']);
    check('a group without them is listed to a member as one they are not in', await claude.until(`${row('Organisers')}?.classList.contains('is-closed')`, 30000));
    await openRoom(alice, 'Editors');
    await openRoom(claude, 'Editors');
    check('the member’s computer is handed the group key', await claude.until("!document.querySelector('.ct-input').disabled", 30000), await claude.js("document.querySelector('.ct-note').textContent"));
    await alice.shot('alice-group'); await claude.shot('claude-group');
    await say(claude, 'Draft two is in the Editors folder.');
    check('a group message reaches the group', await alice.until(hasMessage('Claude', 'Draft two is in the Editors folder.'), 15000));
    check('it is not in the Everyone chat', await openRoom(alice, 'Everyone') && await alice.until(hasMessage('Claude', 'Yes — the argument is in section two.')) && !(await alice.js(hasMessage('Claude', 'Draft two is in the Editors folder.'))));
    await say(claude, 'And the index.');
    check('news in another group shows on the arrow, and on its row', await alice.until("!!document.querySelector('.ct-nav-room .ct-nav-dot')", 15000) && await toList(alice) && await alice.js(`${row('Editors')}.classList.contains('is-unread')`));
    await alice.shot('alice-groups-list');
    // Taking Claude out of the group, from its row's right-click menu.
    await alice.js(`${row('Editors')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 120 }))`);
    await alice.until("!!document.querySelector('.ex-menu')");
    await alice.js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith('Edit group')).click()");
    await alice.until("!!document.querySelector('.ct-person')");
    await alice.js("(() => { for (const row of document.querySelectorAll('.ct-person')) if (row.querySelector('.ct-person-name').textContent === 'Claude') row.querySelector('input').click(); return true; })()");
    check('taking someone out warns what that means, before saving', await alice.until("document.querySelector('.ct-editor-hint').classList.contains('is-warning')", 3000));
    await alice.shot('alice-edit-group');
    await alice.js("(document.querySelector('.ct-editor').requestSubmit(), true)");
    check('taking a member out of a group leaves them outside it', await claude.until(`${shownRoom} === 'Everyone'`, 30000) && await toList(claude) && await claude.until(`${row('Editors')}?.classList.contains('is-closed')`, 10000));
    check('the group keeps what was written', await alice.until(hasMessage('Claude', 'Draft two is in the Editors folder.'), 5000));

    // --- expanded (assistantView.js) ------------------------------------------------------------------------
    await alice.js("document.getElementById('assistant-expand').click(), true");
    check('expanded, the row over the chat is the only header, with the count, and writers have faces', await alice.until(`[
      getComputedStyle(document.querySelector('.activity-head')).display === 'none',
      getComputedStyle(document.querySelector('.ct-nav-online')).display !== 'none',
      getComputedStyle(document.querySelector('.ct-avatar')).display !== 'none',
    ].every(Boolean)`, 3000));

    // --- pictures (faces.js) --------------------------------------------------------------------------------
    // Alice's picture made from a photo-sized one in her window, as choosing one in the Share panel does.
    const made = await alice.js(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 1000;
      const g = canvas.getContext('2d'); g.fillStyle = '#7a3b52'; g.fillRect(0, 0, 1600, 1000);
      g.fillStyle = '#e9d9b0'; g.beginPath(); g.arc(800, 500, 320, 0, 7); g.fill();
      const file = new File([await new Promise((r) => canvas.toBlob(r, 'image/png'))], 'photo.png', { type: 'image/png' });
      const face = await (await import('./js/faces.js')).makeFace(file);
      await window.integra.collab.setFace(face);
      return { bytes: atob(face).length, webp: atob(face).slice(8, 12) === 'WEBP' };
    })()`);
    const pictured = (app, who) => app.until(`[...document.querySelectorAll('.ct-group')].some((g) => g.querySelector('.ct-name')?.textContent === ${JSON.stringify(who)} && g.querySelector('.ct-avatar img'))`, 20000);
    await openRoom(alice, 'Everyone'); await openRoom(claude, 'Everyone');
    check('a chosen picture is made small in the window and shows beside its writer’s messages for both', made.webp && made.bytes <= 16384
      && await pictured(alice, 'You') && await pictured(claude, 'Alice'), JSON.stringify(made));
    await claude.js("document.getElementById('share-button').click(), true");
    await claude.until("!!document.querySelector('.social-action[data-action=share]')");
    await claude.js("document.querySelector('.social-action[data-action=share]').click(), true");
    check('the Share panel shows it in Alice’s row of members', await claude.until("[...document.querySelectorAll('.share-member')].some((r) => r.querySelector('.share-name')?.textContent === 'Alice' && r.querySelector('.share-member-face img'))", 10000));
    await claude.shot('claude-share-pictures');
    await claude.js("document.getElementById('share-button').click(), true");
    await alice.shot('alice-expanded');
    await alice.js("document.getElementById('assistant-expand').click(), true");

    // --- Resync now (sharePanel.js) -----------------------------------------------------------------------
    const status = await claude.js('window.integra.collab.resync().then(() => true)').catch((e) => e.message);
    check('Resync now reconnects a member and they keep syncing', status === true && await (async () => {
      await openRoom(alice, 'Everyone'); await openRoom(claude, 'Everyone');
      await say(alice, 'Back in step?');
      return claude.until(hasMessage('Alice', 'Back in step?'), 30000);
    })(), String(status));
    check('no renderer errors', !alice.errors().length && !claude.errors().length, [...alice.errors(), ...claude.errors()].join(' | ').slice(0, 300));

    if (flag('--keep')) {
      await fsp.writeFile(LIVE, JSON.stringify({ pid: process.pid, port: claude.port, alicePort: alice.port, base }));
      console.log(`\nKept open: Alice's window is yours; Claude answers with --say. Stop with --stop.`);
      await new Promise((resolve) => { process.on('SIGTERM', resolve); process.on('SIGINT', resolve); for (const a of apps) a.child.once('exit', resolve); });
    }
  } catch (error) {
    check('the run finished', false, error.message);
    for (const app of apps) if (app.errors().length) console.log(`${app.name}: ${app.errors().join('\n').slice(0, 1500)}`);
  } finally {
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    await stop();
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
}

(flag('--say') || flag('--read') || flag('--stop') ? kept() : run()).catch((error) => { console.error(error); process.exit(1); });
