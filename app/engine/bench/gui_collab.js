#!/usr/bin/env node
'use strict';
/*
 * Integra GUI shared vaults, live: real app instances, a real (local) HyperDHT, the real UI.
 *
 *   node bench/gui_collab.js [--label <name>]
 *
 * Alice shares a vault from the title bar's Share panel; Bob joins from an open vault's
 * vault menu with her invite. Carol later joins from the launcher. Then: live typing both
 * ways (latency measured), simultaneous typing
 * converging, Alice's labelled cursor in Bob's editor, presence faces, a pasted image, a
 * rename and a delete crossing over (deletes go to a stand-in Trash), a PDF marked up in both
 * readers (a stroke crosses over; marking at once keeps every stroke), Bob editing while his
 * app is closed and merging on restart, Alice removing Bob, and a third Mac joining with a
 * fresh invite after the old one stopped working.
 *
 * Throwaway vaults and profiles only, never the user's. The DHT is a testnet on 127.0.0.1,
 * never the public network. Keys use Chromium's mock keychain (never the login keychain).
 * Native dialogs are answered from each app's inspector (as gui_cdp.js does). At most two
 * app instances run at once, and free memory is checked first (8 GB Mac).
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-collab-${LABEL}`);
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function freeMemoryPercent() {
  const out = execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8' });
  return Number(/free percentage: (\d+)%/.exec(out)?.[1] || 0);
}

/** One instance: the vault window (`vault`) or the launcher (no vault), dialogs answered. */
async function launch(name, { profile, vault = null, env, out }) {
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
    const { dialog, shell, clipboard } = process.mainModule.require('electron');
    const fs = process.mainModule.require('node:fs'), path = process.mainModule.require('node:path');
    globalThis.__answers = { response: 1 }; globalThis.__dialogs = [];
    dialog.showMessageBox = async (_w, o) => { __dialogs.push({ kind: 'confirm', message: o.message, detail: o.detail }); return { response: __answers.response }; };
    dialog.showSaveDialog = async (_w, o) => { __dialogs.push({ kind: 'save', defaultPath: o.defaultPath }); return { canceled: __answers.canceled === true, filePath: __answers.save }; };
    clipboard.writeText = text => { globalThis.__invite = text; };
    shell.trashItem = async (file) => { __dialogs.push({ kind: 'trash', file }); fs.renameSync(file, path.join(${JSON.stringify(out)}, 'trash-' + Date.now() + '-' + path.basename(file))); };
    return true;
  })()`);
  app.answer = (more) => app.main.js(`Object.assign(globalThis.__answers, ${JSON.stringify(more)}), true`);
  app.dialogs = () => app.main.js('globalThis.__dialogs');
  app.attach = async (file) => {
    let page;
    for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/' + file)); } catch { /* loading */ } }
    if (!page) throw new Error(`${name}: no ${file}`);
    app.page = await session(page.webSocketDebuggerUrl);
    await app.page.send('Page.enable');
    return app.page;
  };
  app.js = (e) => app.page.js(e);
  app.until = async (expression, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); } return false; };
  app.shot = async (file) => { await delay(400); const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

const CM = "document.querySelector('.cm-content')";
/** The editor's own document (not its DOM, which also holds collaborators' cursor labels). */
const VIEW = "(await import('@codemirror/view')).EditorView.findFromDOM(document.querySelector('.cm-editor'))";
const typeAt = async (app, where, text) => {
  await app.js(`(async () => { const v = ${VIEW}; v.focus(); v.dispatch({ selection: { anchor: ${where === 'end' ? 'v.state.doc.length' : '0'} } }); return true; })()`);
  await app.page.send('Input.insertText', { text });
};
const editorText = (app) => app.js(`(async () => ${VIEW}.state.doc.toString())()`);
const hasText = (needle) => `(async () => ${VIEW}.state.doc.toString().includes(${JSON.stringify(needle)}))()`;
async function openSharing(app) {
  await app.js("document.getElementById('share-button').click()");
  await app.until("!!document.querySelector('.social-action[data-action=share]')");
  await app.js("document.querySelector('.social-action[data-action=share]').click()");
}

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const free = freeMemoryPercent();
  if (free < 15) { console.error(`Only ${free}% memory free; close some apps and run again.`); process.exit(2); }
  check('enough free memory to run two instances', true, `${free}% free`);

  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-collab-bench-'));
  const aRoot = path.join(base, 'Reading group'), bRoot = path.join(base, 'Bob', 'Reading group'), cRoot = path.join(base, 'Carol', 'Reading group'), localRoot = path.join(base, 'Bob', 'Local notes');
  await fsp.mkdir(aRoot, { recursive: true }); await fsp.mkdir(path.dirname(bRoot), { recursive: true }); await fsp.mkdir(path.dirname(cRoot), { recursive: true });
  await fsp.writeFile(path.join(aRoot, 'Welcome.md'), '# Welcome\n\nThis week: chapter one.\n');
  await fsp.writeFile(path.join(aRoot, 'Questions.md'), '- What is the argument?\n');
  await fsp.mkdir(localRoot); await fsp.writeFile(path.join(localRoot, 'Welcome.md'), '# My local notes\n');
  const read = (root, rel) => fsp.readFile(path.join(root, rel), 'utf8').catch(() => null);
  const apps = [];
  const start = async (...a) => { const app = await launch(...a); apps.push(app); return app; };
  try {
    // --- Alice shares from the Share panel ------------------------------------------------------
    const alice = await start('alice', { profile: path.join(base, 'alice-profile'), vault: aRoot, env, out: base });
    await alice.attach('index.html');
    await alice.until(`${CM} && ${CM}.innerText.includes('chapter one')`);
    await alice.until("!document.getElementById('share-area').hidden");
    check('the title bar has one Social button', await alice.js("document.getElementById('share-button').textContent === 'Social' && !document.getElementById('join-vault-button')"));
    await openSharing(alice);
    await alice.until("document.querySelector('.share-panel:not([hidden]) h2')?.textContent === 'Share this vault'");
    await alice.js("(() => { const i = document.querySelector('.share-panel input'); i.value = 'Alice'; return true; })()");
    await alice.js("[...document.querySelectorAll('.share-panel button')].find((b) => b.textContent === 'Share…').click()");
    const shared = await alice.until("document.getElementById('share-button').classList.contains('is-shared')", 20000);
    const confirm = (await alice.dialogs()).find((d) => d.kind === 'confirm');
    check('Share… asks first, saying how many files and what members can see', shared && /2 files/.test(confirm?.detail || '') && /IP address/.test(confirm?.detail || ''), confirm?.message);
    await alice.shot('alice-shared-panel');
    // The link holds the vault key: the main process puts it on the clipboard; the window only hears it is there.
    const copied = await alice.js('window.integra.collab.invite()');
    const invite = await alice.main.js('globalThis.__invite');
    check('the invite is one bare code, and the window never sees it', /^[A-Za-z0-9_-]{200,}$/.test(invite) && !JSON.stringify(copied).includes(invite.slice(0, 40)), JSON.stringify(copied));
    const marker = JSON.parse(await read(aRoot, '.integra/shared.json'));
    check('the folder is marked shared without holding the key', marker.vaultId && !JSON.stringify(marker).includes(invite.slice(15)));
    await alice.js("document.getElementById('share-button').click()");

    // --- Bob joins from a vault already open, with pending local edits ---------------------------
    const bob = await start('bob', { profile: path.join(base, 'bob-profile'), vault: localRoot, env, out: base });
    await bob.attach('index.html');
    await bob.until(`${CM} && ${CM}.innerText.includes('My local notes')`);
    await bob.js("document.getElementById('share-button').click()");
    check('Social opens a compact menu with Share and Join', await bob.until("!!document.querySelector('.share-panel.is-menu:not([hidden]) .social-action[data-action=share]') && !!document.querySelector('.social-action[data-action=join]')"));
    await bob.shot('bob-social-menu');
    await bob.js("document.querySelector('.social-action[data-action=join]').click()");
    check('Join from Social opens the invite form', await bob.until("document.querySelector('.join-vault')?.open"));
    await bob.js("document.querySelector('.join-vault .settings-close').click()");
    await bob.js("document.getElementById('vault-switcher').click()");
    await bob.until("[...document.querySelectorAll('.vault-menu-item')].some(b => b.textContent === 'Join shared vault…')");
    await bob.js("[...document.querySelectorAll('.vault-menu-item')].find(b => b.textContent === 'Join shared vault…').click()");
    check('Join opens inside the app from the vault menu', await bob.until("document.querySelector('.join-vault')?.open"));
    await bob.js("(() => { const t = document.querySelector('.join-vault textarea'); t.value = 'https://example.com'; t.dispatchEvent(new Event('input')); return true; })()");
    check('a foreign link shows an error and cannot join', await bob.until("document.querySelector('.join-vault-preview.is-error')?.textContent.includes('not an Integra invite') && document.querySelector('.join-vault button[type=submit]').disabled"));
    await bob.js(`(() => { const t = document.querySelector('.join-vault textarea'); t.value = ${JSON.stringify(invite)}; t.dispatchEvent(new Event('input')); const a = document.querySelector('.join-vault input'); a.value = 'Bob'; a.dispatchEvent(new Event('input')); return true; })()`);
    check('Join previews the vault name and enables the folder chooser', await bob.until("document.querySelector('.join-vault-preview').textContent === 'Invite to “Reading group”' && !document.querySelector('.join-vault button[type=submit]').disabled"));
    await bob.shot('bob-join-vault');
    await bob.answer({ canceled: true });
    await bob.js("document.querySelector('.join-vault form').requestSubmit()");
    check('cancelling the folder chooser keeps the form and the local vault', await bob.until("document.querySelector('.join-vault')?.open && !document.querySelector('.join-vault button[type=submit]').disabled && document.getElementById('vault-name').textContent === 'Local notes'"));
    // Simulate a queued edit just before submission; the leaving event must flush it to Local notes.
    await bob.js(`(async () => { const v = ${VIEW}; v.dispatch({ changes: { from: v.state.doc.length, insert: 'Saved before joining.\\n' } }); document.querySelector('.join-vault form').requestSubmit(); return true; })()`);
    // That submission still cancels. Retry with a chosen destination.
    await bob.until("!document.querySelector('.join-vault button[type=submit]').disabled");
    await bob.answer({ save: bRoot, canceled: false });
    await bob.js("document.querySelector('.join-vault form').requestSubmit()");
    check('joining switches the current window to the shared vault', await bob.until("!document.querySelector('.join-vault') && document.getElementById('vault-name').textContent === 'Reading group'"));
    check('pending edits were saved in the original local vault', (await read(localRoot, 'Welcome.md')).includes('Saved before joining.'));
    const t0 = Date.now();
    const arrived = await bob.until("[...document.querySelectorAll('.tree .row')].some((r) => r.textContent.includes('Questions'))", 30000);
    check('Bob’s vault fills in with Alice’s notes', arrived && (await read(bRoot, 'Welcome.md')) === '# Welcome\n\nThis week: chapter one.\n', `${Date.now() - t0} ms`);
    await bob.js("[...document.querySelectorAll('.tree .row')].find((r) => r.textContent.includes('Welcome')).click()");
    await bob.until(`${CM} && ${CM}.innerText.includes('chapter one')`);
    await openSharing(bob);
    const bobPanel = await bob.until("[...document.querySelectorAll('.share-panel:not([hidden]) .share-member')].some((r) => r.textContent.includes('Creator'))", 10000);
    check('only the creator can invite: Bob’s panel has no invite button', bobPanel && await bob.js("![...document.querySelectorAll('.share-panel button')].some((b) => b.textContent === 'Copy invite code')"));
    await bob.js("document.getElementById('share-button').click()");

    // --- live typing ------------------------------------------------------------------------------
    await typeAt(alice, 'end', ' Alice is typing.');
    const t1 = Date.now();
    const seen = await bob.until(hasText('Alice is typing.'), 15000);
    check('Bob sees Alice’s typing live', seen, `${Date.now() - t1} ms`);
    const caret = await bob.until("document.querySelector('.cm-ySelectionInfo')?.textContent === 'Alice'", 15000);
    check('Alice’s cursor shows in Bob’s note, labelled with her name', caret);
    await typeAt(bob, 'start', 'Bob: ');
    const t2 = Date.now();
    check('Alice sees Bob’s typing live', await alice.until(hasText('Bob: '), 15000), `${Date.now() - t2} ms`);
    check('each sees the other’s face in the note header', await alice.until("[...document.querySelectorAll('#note-people .face')].some((f) => f.title === 'Bob')") && await bob.until("[...document.querySelectorAll('#note-people .face')].some((f) => f.title === 'Alice')"));
    await Promise.all([typeAt(alice, 'end', ' [A1]'), typeAt(bob, 'end', ' [B1]')]);
    await alice.until(hasText('[B1]'), 10000); await bob.until(hasText('[A1]'), 10000);
    const [ta, tb] = [await editorText(alice), await editorText(bob)];
    check('typing at the same moment converges to the same text', ta === tb && ta.includes('[A1]') && ta.includes('[B1]'), JSON.stringify(ta.slice(-60)));
    await delay(800);
    check('both files on disk are identical', (await read(aRoot, 'Welcome.md')) === (await read(bRoot, 'Welcome.md')));
    await alice.shot('alice-live'); await bob.shot('bob-live');

    // --- files: image, rename, delete -------------------------------------------------------------
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const link = await alice.js(`window.integra.vault.storeMedia(new Uint8Array(${JSON.stringify([...png])}), 'image/png', 'Welcome.md')`);
    const mediaName = /media\/[^)\]]+/.exec(String(link?.link || link))?.[0];
    check('a pasted image reaches Bob byte for byte', mediaName && await (async () => { for (let t = 0; t < 100; t++) { const b = await fsp.readFile(path.join(bRoot, mediaName)).catch(() => null); if (b && b.equals(png)) return true; await delay(150); } return false; })(), mediaName);
    await alice.js("window.integra.vault.rename('Questions.md', 'Discussion questions.md')");
    check('a rename crosses over', await (async () => { for (let t = 0; t < 100; t++) { if ((await read(bRoot, 'Discussion questions.md')) && !(await read(bRoot, 'Questions.md'))) return true; await delay(150); } return false; })());
    await fsp.writeFile(path.join(aRoot, 'Scratch.md'), 'temporary\n');
    await (async () => { for (let t = 0; t < 100 && !(await read(bRoot, 'Scratch.md')); t++) await delay(150); })();
    await alice.js("window.integra.vault.trash('Scratch.md')");
    check('a delete crosses over, into Bob’s Trash rather than gone', await (async () => { for (let t = 0; t < 100; t++) { if (!(await read(bRoot, 'Scratch.md')) && (await bob.dialogs()).some((d) => d.kind === 'trash')) return true; await delay(150); } return false; })());

    // --- a PDF, open on both Macs: marks cross over, and marking at once loses nothing ------------
    const pdfBytes = Buffer.from(await alice.js("integra.pdf.defaults().then((o) => integra.pdf.preview('Welcome.md', o)).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); })"), 'base64');
    await fsp.writeFile(path.join(aRoot, 'Paper.pdf'), pdfBytes);
    const same = async (rel) => { for (let t = 0; t < 150; t++) { const [a, b] = await Promise.all([fsp.readFile(path.join(aRoot, rel)).catch(() => null), fsp.readFile(path.join(bRoot, rel)).catch(() => null)]); if (a && b && a.equals(b)) return a; await delay(150); } return null; };
    check('a PDF reaches Bob byte for byte', Boolean(await same('Paper.pdf')));
    const READER = "document.querySelector('.media-viewer .pdf-reader')";
    const openPdf = async (app) => {
      await app.until("[...document.querySelectorAll('.tree .row')].some((r) => r.textContent.includes('Paper.pdf'))");
      await app.js("[...document.querySelectorAll('.tree .row')].find((r) => r.textContent.includes('Paper.pdf')).click()");
      return app.until(`!!${READER}?.pdf?.doc`);
    };
    const inksIn = (app, rel) => app.js(`(async () => { const { openDocument } = await import('./js/pdfLib.js'); const f = await integra.pdfFile.read(${JSON.stringify(rel)}).catch(() => null); if (!f) return 0;
      const d = await (await openDocument(integra, f.bytes)).promise; const tops = []; for (const a of await (await d.getPage(1)).getAnnotations()) if (a.subtype === 'Ink') tops.push(Math.round(a.rect[3])); await d.destroy(); window.__tops = window.__tops || {}; window.__tops[${JSON.stringify(rel)}] = tops.sort(); return tops.length; })()`);
    // The open reader shows the file on disk now (a reader that won keeps its marks as live editors).
    const current = (app) => app.js(`integra.pdfFile.stat('Paper.pdf').then((s) => { const f = ${READER}.pdf.file; return s.mtimeMs === f.mtimeMs && s.size === f.size; })`);
    const pen = async (app, y) => {
      await app.until(`!!${READER}.querySelector('.page[data-page-number="1"] canvas')`); // a reload may be redrawing
      await app.js(`(() => { const b = ${READER}.querySelector('.pdf-tool[aria-label^="Draw"]'); if (!b.classList.contains('is-on')) b.click(); })()`);
      await delay(400);
      const [x0, y0, w, h] = await app.js(`(() => { const b = ${READER}.querySelector('.page[data-page-number="1"]').getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })()`);
      const m = (type, x, yy, buttons = 0) => app.page.send('Input.dispatchMouseEvent', { type, x, y: yy, button: 'left', buttons, clickCount: 1 });
      await m('mouseMoved', x0 + w * 0.2, y0 + h * y); await m('mousePressed', x0 + w * 0.2, y0 + h * y, 1);
      for (let i = 1; i <= 10; i++) await m('mouseMoved', x0 + w * (0.2 + 0.04 * i), y0 + h * (y + 0.004 * i), 1);
      await m('mouseReleased', x0 + w * 0.6, y0 + h * (y + 0.04));
    };
    check('both open the PDF in Integra’s reader', await openPdf(alice) && await openPdf(bob));
    await pen(alice, 0.3);
    const t3 = Date.now();
    const crossed = await bob.until(`${READER}.pdf.doc.getPage(1).then((p) => p.getAnnotations()).then((a) => a.some((x) => x.subtype === 'Ink'))`, 20000);
    check('Alice’s pen stroke shows in Bob’s open reader, with no conflicted copy', crossed && !(await read(bRoot, 'Paper (conflicted copy).pdf')), `${Date.now() - t3} ms`);
    await bob.shot('bob-pdf-from-alice');
    // Marking at the same moment: one version wins the file; the other is kept as a conflicted copy.
    await Promise.all([pen(alice, 0.5), pen(bob, 0.6)]);
    await delay(9000);
    await same('Paper.pdf');
    const counts = {};
    for (const [who, app] of [['alice', alice], ['bob', bob]]) {
      counts[who] = { main: await inksIn(app, 'Paper.pdf'), copy: await inksIn(app, 'Paper (conflicted copy).pdf'), current: await current(app), strokes: await app.js('window.__tops') };
    }
    // Three strokes were drawn; the first is in both versions, so main + copy holds at least 4 when they split.
    const kept = (c) => c.main === 3 || c.main + c.copy >= 4;
    check('marking at the same moment loses no stroke on either Mac, and both readers show the current file', kept(counts.alice) && kept(counts.bob) && counts.alice.current && counts.bob.current, JSON.stringify(counts));
    await alice.shot('alice-pdf-together');

    // --- Bob away -------------------------------------------------------------------------------------
    await bob.quit(); apps.splice(apps.indexOf(bob), 1);
    await fsp.writeFile(path.join(bRoot, 'Discussion questions.md'), '- What is the argument?\n- Bob, offline: who is it for?\n');
    await fsp.writeFile(path.join(aRoot, 'Welcome.md'), (await read(aRoot, 'Welcome.md')) + '\nAlice, while Bob was away.\n');
    const bob2 = await start('bob', { profile: path.join(base, 'bob-profile'), vault: bRoot, env, out: base });
    await bob2.attach('index.html');
    const merged = await (async () => { for (let t = 0; t < 200; t++) { if ((await read(aRoot, 'Discussion questions.md'))?.includes('Bob, offline') && (await read(bRoot, 'Welcome.md'))?.includes('while Bob was away')) return true; await delay(150); } return false; })();
    check('edits made while one app was closed merge both ways on reopening', merged);

    // --- Alice removes Bob ----------------------------------------------------------------------------
    await openSharing(alice);
    await alice.until("[...document.querySelectorAll('.share-member')].some((r) => r.textContent.includes('Bob') && r.textContent.includes('online'))", 20000);
    await alice.shot('alice-members');
    await alice.js("[...document.querySelectorAll('.share-member')].find((r) => r.textContent.includes('Bob')).querySelector('.share-role').click()");
    await alice.until("[...document.querySelectorAll('.ex-menu-item')].some((b) => b.textContent.startsWith('Remove from vault'))");
    await alice.js("[...document.querySelectorAll('.ex-menu-item')].find((b) => b.textContent.startsWith('Remove from vault')).click()");
    const removedNotice = await bob2.until("window.integra.collab.state().then((s) => /removed from this vault/.test(s.vault?.paused || ''))", 20000);
    const removeConfirm = (await alice.dialogs()).find((d) => d.kind === 'confirm' && /Remove Bob/.test(d.message));
    check('Remove asks first, then Bob is told he was removed', removeConfirm && removedNotice, removeConfirm?.message);
    await fsp.writeFile(path.join(bRoot, 'After removal.md'), 'should not arrive\n');
    await delay(3000);
    check('Bob’s changes no longer reach Alice', !(await read(aRoot, 'After removal.md')));
    await alice.js('window.integra.collab.invite()');
    const freshInvite = await alice.main.js('globalThis.__invite');
    check('the invite code changed', /^[A-Za-z0-9_-]+$/.test(freshInvite) && freshInvite !== invite);
    await bob2.quit(); apps.splice(apps.indexOf(bob2), 1);

    // --- Carol joins with the new link ------------------------------------------------------------------
    const carol = await start('carol', { profile: path.join(base, 'carol-profile'), env, out: base });
    await carol.attach('launch.html');
    await carol.until("document.body.dataset.view === 'home'");
    await carol.answer({ save: cRoot });
    await carol.js(`(() => { document.getElementById('join').click(); const t = document.getElementById('join-invite'); t.value = ${JSON.stringify(freshInvite)}; document.getElementById('join-alias').value = 'Carol'; document.getElementById('join-form').requestSubmit(); return true; })()`);
    await carol.attach('index.html');
    const carolHas = await (async () => { for (let t = 0; t < 200; t++) { if ((await read(cRoot, 'Welcome.md'))?.includes('while Bob was away')) return true; await delay(150); } return false; })();
    check('a newcomer with the new invite gets the vault', carolHas);
    check('Bob’s file written after his removal never reached Carol either', !(await read(cRoot, 'After removal.md')));
    for (const app of apps) check(`${app.name}: no renderer errors`, app.errors().length === 0, app.errors().slice(0, 2).join(' | '));
  } catch (error) {
    check('the bench ran to the end', false, error.message);
  } finally {
    for (const app of apps) await app.quit();
    await testnet.destroy();
    await fsp.writeFile(path.join(__dirname, 'results', `gui-collab-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    await fsp.rm(base, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}`);
    process.exit(failed ? 1 : 0);
  }
})();
