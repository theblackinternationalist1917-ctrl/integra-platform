#!/usr/bin/env node
'use strict';
/* Real Electron permission controls, two disposable profiles/vaults, loopback DHT only.
 * Chromium's mock Keychain is used; native dialogs record their text and approve.
 * Run after other GUI benches finish: node bench/gui_collab_permissions.js --label NAME */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = String(arg('--label') || new Date().toISOString().slice(0, 16)).replace(/[^a-z0-9._-]/gi, '-');
const OUT = path.join(__dirname, 'results', `gui-collab-permissions-${LABEL}`);
const results = [], apps = [];
const check = (name, ok, detail = '') => {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const essential = (name, ok, detail = '') => { check(name, ok, detail); if (!ok) throw new Error(name); };
const VIEW = "(await import('@codemirror/view')).EditorView.findFromDOM(document.querySelector('.cm-editor'))";
const hasText = text => `(async () => ${VIEW}?.state.doc.toString().includes(${JSON.stringify(text)}))()`;
const READONLY = `(async () => ${VIEW}?.state.facet((await import('@codemirror/state')).EditorState.readOnly))()`;
const READER = "document.querySelector('.media-viewer .pdf-reader')";
const state = expression => `integra.collab.state().then(s => Boolean(s.vault && (${expression})))`;

function paper() {
  const content = 'BT /F1 16 Tf 30 330 Td (Protected team paper) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let body = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const at = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  return Buffer.from(body);
}

async function launch(name, { profile, vault = null, env, base }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', ...(vault ? ['--vault', vault, '--open', 'Welcome.md'] : []), `--user-data-dir=${profile}`,
    '--use-mock-keychain', `--remote-debugging-port=${port}`, `--inspect=${inspect}`];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args,
    { cwd: GUI, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const app = { name, child, output: '' }; apps.push(app);
  child.stdout.on('data', d => { app.output += d; }); child.stderr.on('data', d => { app.output += d; });
  app.quit = async () => {
    if (child.exitCode !== null) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(6000)]);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
  };
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  if (!main) throw new Error(`${name}: main process did not appear`);
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => {
    const { dialog, shell } = process.mainModule.require('electron');
    const fs = process.mainModule.require('node:fs'), path = process.mainModule.require('node:path'), crypto = process.mainModule.require('node:crypto');
    globalThis.__answers = { response: 1 }; globalThis.__dialogs = [];
    dialog.showMessageBox = async (_w, o) => { __dialogs.push({ message: o.message, detail: o.detail }); return { response: __answers.response }; };
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: __answers.save });
    shell.trashItem = async file => fs.renameSync(file, path.join(${JSON.stringify(base)}, 'trash-' + crypto.randomUUID() + '-' + path.basename(file)));
    return true;
  })()`);
  app.answer = more => app.main.js(`Object.assign(__answers, ${JSON.stringify(more)}), true`);
  app.dialogs = () => app.main.js('__dialogs');
  app.attach = async file => {
    let page;
    for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page' && p.url.endsWith('/' + file)); } catch { /* loading */ } }
    if (!page) throw new Error(`${name}: no ${file}`);
    app.page = await session(page.webSocketDebuggerUrl); await app.page.send('Page.enable');
  };
  app.js = expression => app.page.js(expression);
  app.until = async (expression, ms = 30000) => {
    for (let spent = 0; spent < ms; spent += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); }
    return false;
  };
  app.shot = async file => { const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); };
  app.errors = () => app.output.split('\n').filter(line => /\[renderer:error\]|Uncaught/.test(line));
  return app;
}

async function panel(app) {
  if (!await app.js("Boolean(document.querySelector('.share-panel:not([hidden])'))")) await app.js("document.getElementById('share-button').click()");
  await app.until("Boolean(document.querySelector('.share-panel:not([hidden])'))");
  if (await app.js("Boolean(document.querySelector('.share-panel:not([hidden]) .social-action[data-action=share]'))")) await app.js("document.querySelector('.social-action[data-action=share]').click()");
  return app.until("Boolean(document.querySelector('.share-panel:not([hidden]):not(.is-menu)'))");
}
async function click(app, text) {
  return app.js(`(() => { const b = [...document.querySelectorAll('.share-panel button')].find(b => b.textContent === ${JSON.stringify(text)} && !b.disabled); if (!b) return false; b.click(); return true; })()`);
}
async function protect(app, file, on) {
  await panel(app);
  const offered = on
    ? await app.js(`(() => { const s = document.querySelector('.share-panel select[aria-label="Make a file read-only"]'); if (!s || s.disabled || ![...s.options].some(o => o.value === ${JSON.stringify(file)})) return false; s.value = ${JSON.stringify(file)}; s.dispatchEvent(new Event('change')); return true; })()`)
    : await app.js(`(() => { const b = document.querySelector('.share-panel button[aria-label=${JSON.stringify(`Allow members to edit ${file}`)}]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
  essential(`${on ? 'Protect' : 'Unprotect'} ${file} is available in the creator UI`, offered);
  return app.until(state(`s.vault.permissionsReady && s.vault.permissions.find(f => f.path === ${JSON.stringify(file)})?.readOnly === ${on}`));
}
/** The creator's menu on a member's row: its Administrator entry, ticked while that device is one. */
async function administrator(app, alias, on) {
  await panel(app);
  const opened = await app.js(`(() => { const r = [...document.querySelectorAll('.share-panel .share-member')].find(r => r.textContent.includes(${JSON.stringify(alias)})); const b = r?.querySelector('.share-role'); if (!b) return false; b.click(); return true; })()`);
  const entry = opened && await app.until(`[...document.querySelectorAll('.ex-menu-item')].some(b => b.textContent.includes('Administrator') && !b.disabled && b.classList.contains('is-checked') === ${!on})`);
  if (entry) await app.js("[...document.querySelectorAll('.ex-menu-item')].find(b => b.textContent.includes('Administrator')).click()");
  return entry;
}
async function openFile(app, file) {
  await app.until(`[...document.querySelectorAll('.tree .row')].some(r => r.dataset.path === ${JSON.stringify(file)})`);
  await app.js(`document.querySelector('.tree .row[data-path=${JSON.stringify(file)}]').click()`);
  return file.endsWith('.pdf') ? app.until(`Boolean(${READER}?.pdf?.doc)`) : app.until(hasText('Welcome'));
}
async function type(app, text) {
  await app.js(`(async () => { const v = ${VIEW}; v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }); })()`);
  await app.page.send('Input.insertText', { text });
}
async function denied(app, expression) {
  return app.js(`Promise.resolve().then(() => ${expression}).then(() => ({ blocked: false }), e => ({ blocked: true, reason: String(e.message).slice(0, 180) }))`);
}

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const free = Number(/free percentage: (\d+)%/.exec(execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8' }))?.[1] || 0);
  if (free < 15) { console.error(`Only ${free}% memory free; close other GUI benches first.`); process.exit(2); }
  check('enough free memory for two disposable app instances', true, `${free}% free`);
  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map(b => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp('/private/tmp/integra-permissions-ui-');
  const aRoot = path.join(base, 'Team vault'), bRoot = path.join(base, 'Bob', 'Team vault');
  await fsp.mkdir(aRoot); await fsp.mkdir(path.dirname(bRoot));
  await fsp.writeFile(path.join(aRoot, 'Welcome.md'), '# Welcome\n\nA protected team note.\n');
  await fsp.writeFile(path.join(aRoot, 'Paper.pdf'), paper());
  try {
    const alice = await launch('alice', { profile: path.join(base, 'alice-profile'), vault: aRoot, env, base });
    await alice.attach('index.html'); essential('creator opens the original note', await alice.until(hasText('A protected team note')));
    await panel(alice);
    await alice.js("document.querySelector('.share-panel input').value = 'Alice'");
    essential('creator shares through the title bar', await click(alice, 'Share…'));
    essential('creator receives verified permission controls', await alice.until(state('s.vault.isCreator && s.vault.isAdmin && s.vault.permissionsReady')) && await alice.until("[...document.querySelectorAll('.share-panel button')].some(b => b.textContent === 'Lock vault')"));
    const invite = await alice.main.js("process.mainModule.require('electron').clipboard.readText()");
    essential('scratch invite is one bare code', /^[A-Za-z0-9_-]{200,}$/.test(invite));
    const bob = await launch('bob', { profile: path.join(base, 'bob-profile'), env, base });
    await bob.attach('launch.html'); await bob.answer({ save: bRoot });
    essential('member launcher is ready', await bob.until("document.body.dataset.view === 'home'"));
    await bob.js(`(() => { document.getElementById('join').click(); const t = document.getElementById('join-invite'); t.value = ${JSON.stringify(invite)}; t.dispatchEvent(new Event('input')); })()`);
    essential('member launcher validates the scratch invite', await bob.until("document.getElementById('join-preview').textContent === 'Invite to “Team vault”'"));
    await bob.js("document.getElementById('join-alias').value = 'Bob'; document.getElementById('join-form').requestSubmit(); true");
    await bob.attach('index.html');
    essential('member joins with a verified readable vault', await bob.until(state('s.vault.permissionsReady && !s.vault.isAdmin')) && await openFile(bob, 'Welcome.md'));
    await bob.js('window.__resets = 0; integra.collab.onReset(() => window.__resets++); true');
    essential('scratch fixture delays one renderer send before its main-process acceptance', await bob.main.js(`(() => {
      const ipc = process.mainModule.require('electron').ipcMain, original = ipc._invokeHandlers.get('collab:update');
      if (!original) return false;
      globalThis.__heldUpdate = null;
      ipc.removeHandler('collab:update');
      ipc.handle('collab:update', (...args) => new Promise((resolve, reject) => { __heldUpdate = () => Promise.resolve().then(() => original(...args)).then(resolve, reject); }));
      globalThis.__releaseUpdate = () => { ipc.removeHandler('collab:update'); ipc.handle('collab:update', original); __heldUpdate?.(); };
      return true;
    })()`));
    await type(bob, ' UNSENT_BEFORE_PROTECTION');
    essential('renderer retains the deliberately unsettled edit', await bob.until(hasText('UNSENT_BEFORE_PROTECTION')));

    essential('creator protects the team note', await protect(alice, 'Welcome.md', true));
    essential('member learns note protection and a renderer reset', await bob.until(state('s.vault.permissionsReady && s.vault.permissions.find(f => f.path === "Welcome.md")?.readOnly')) && await bob.until(READONLY) && await bob.js('__resets > 0'));
    check('protected note visibly explains read-only access', await bob.js("(() => { const n = document.querySelector('.editor-permission'); return Boolean(n && !n.hidden && n.getBoundingClientRect().height > 0 && /read.only/i.test(n.textContent) && !getComputedStyle(n).maskImage.includes('url')); })()"));
    const vaultId = await bob.js('integra.collab.state().then(s => s.vault.id)');
    const recoveryDir = path.join(base, 'bob-profile', 'collab', vaultId, 'rejected-edits');
    const recoveries = (await fsp.readdir(recoveryDir)).filter(file => file.endsWith('.content'));
    check('permission reset durably recovers the unsent body outside the shared vault', (await Promise.all(recoveries.map(file => fsp.readFile(path.join(recoveryDir, file), 'utf8')))).some(text => text.includes('UNSENT_BEFORE_PROTECTION')) && !await bob.js("integra.vault.read('Welcome.md').then(n => n.content.includes('UNSENT_BEFORE_PROTECTION'))"));
    await bob.main.js('__releaseUpdate(); true');
    await type(bob, ' FORBIDDEN_MEMBER_EDIT');
    check('protected editor blocks ordinary typing', !await bob.js(hasText('FORBIDDEN_MEMBER_EDIT')));
    const memberWrite = await denied(bob, "integra.vault.writeForce('Welcome.md', 'FORBIDDEN_WRITE')");
    check('main process blocks direct member overwrite', memberWrite.blocked, memberWrite.reason);
    const memberRename = await denied(bob, "integra.vault.rename('Welcome.md', 'Moved.md')");
    check('protected note cannot be renamed', memberRename.blocked, memberRename.reason);
    await bob.shot('member-readonly-note');

    essential('creator protects the PDF', await protect(alice, 'Paper.pdf', true));
    essential('member opens protected PDF for reading', await bob.until(state('s.vault.permissionsReady && s.vault.permissions.find(f => f.path === "Paper.pdf")?.readOnly')) && await openFile(bob, 'Paper.pdf'));
    check('protected PDF annotation tools are disabled', await bob.until(`${READER}.pdf.writable === false && ${READER}.querySelector('.pdf-tool[aria-label^="Draw"]').disabled`));
    const pdfWrite = await denied(bob, "integra.pdfFile.read('Paper.pdf').then(f => integra.pdfFile.write('Paper.pdf', f.bytes, f))");
    check('main process blocks protected PDF writes', pdfWrite.blocked, pdfWrite.reason);
    await bob.shot('member-readonly-pdf');

    essential('creator sees the specific member device', await alice.until(state('s.vault.members.some(m => m.alias === "Bob" && !m.creator)')));
    const device = await bob.js('integra.collab.state().then(s => s.vault.members.find(m => m.you).device)');
    essential('creator appoints administrator from the member’s row', await administrator(alice, 'Bob', true));
    essential('member receives designated administrator role', await bob.until(state(`s.vault.permissionsReady && s.vault.isAdmin && !s.vault.isCreator && s.vault.members.find(m => m.you).device === ${JSON.stringify(device)}`)));
    await panel(alice); await alice.until("[...document.querySelectorAll('.share-panel .share-member')].some(r => r.textContent.includes('Bob') && r.textContent.includes('Admin'))");
    await alice.shot('creator-controls');
    await openFile(bob, 'Welcome.md'); essential('administrator may edit protected contents', await bob.until(`(async () => !await (${READONLY}))()`));
    await type(bob, ' ADMIN_ALLOWED'); essential('administrator edits sync into the creator’s note', await alice.until(hasText('ADMIN_ALLOWED')));
    const adminRename = await denied(bob, "integra.vault.rename('Welcome.md', 'Admin moved.md')");
    check('administrator must clear protection before renaming', adminRename.blocked, adminRename.reason);
    const adminInvite = await denied(bob, 'integra.collab.invite()');
    check('administrator cannot issue invites', adminInvite.blocked, adminInvite.reason);
    await panel(bob);
    check('administrator panel has lockdown but no invite control', await bob.js("[...document.querySelectorAll('.share-panel button')].some(b => b.textContent === 'Lock vault') && ![...document.querySelectorAll('.share-panel button')].some(b => b.textContent === 'Copy invite code')"));
    await bob.shot('administrator-controls');

    essential('administrator activates emergency lockdown through the UI', await click(bob, 'Lock vault'));
    essential('both devices activate the locked permission generation', await bob.until(state('s.vault.permissionsReady && s.vault.locked')) && await alice.until(state('s.vault.permissionsReady && s.vault.locked')));
    check('lockdown preserves reading for both people', await alice.js("integra.vault.read('Welcome.md').then(n => n.content.includes('ADMIN_ALLOWED'))") && await bob.js("integra.vault.read('Welcome.md').then(n => n.content.includes('ADMIN_ALLOWED'))"));
    check('lockdown disables creator and administrator editors', await alice.until(READONLY) && await bob.until(READONLY));
    for (const [name, app, expression] of [
      ['creator overwrite', alice, "integra.vault.writeForce('Welcome.md', 'LOCKED')"],
      ['administrator overwrite', bob, "integra.vault.writeForce('Welcome.md', 'LOCKED')"],
      ['administrator rename', bob, "integra.vault.rename('Welcome.md', 'Locked moved.md')"],
      ['creator new note', alice, "integra.vault.create('Emergency.md', 'LOCKED')"],
      ['administrator new folder', bob, "integra.vault.mkdir('', 'Emergency folder')"],
      ['administrator deletion', bob, "integra.vault.trash('Welcome.md')"],
      ['administrator PDF save', bob, "integra.pdfFile.read('Paper.pdf').then(f => integra.pdfFile.write('Paper.pdf', f.bytes, f))"],
    ]) { const result = await denied(app, expression); check(`lockdown blocks ${name}`, result.blocked, result.reason); }
    await bob.shot('vault-locked');
    await panel(bob); await bob.shot('vault-locked-panel');
    essential('administrator unlocks through the UI', await click(bob, 'Unlock vault'));
    essential('unlock restores the administrator’s writing access', await bob.until(state('s.vault.permissionsReady && !s.vault.locked')) && await bob.until(`(async () => !await (${READONLY}))()`));
    await type(bob, ' ADMIN_RESUMED'); essential('editing resumes after unlock', await alice.until(hasText('ADMIN_RESUMED')));

    essential('creator revokes the administrator from the member’s row', await administrator(alice, 'Bob', false));
    essential('revocation restores ordinary member protection', await bob.until(state('s.vault.permissionsReady && !s.vault.isAdmin')) && await bob.until(READONLY));
    const revokedLock = await denied(bob, 'integra.collab.setLocked(true)');
    check('revoked administrator cannot manage lockdown', revokedLock.blocked, revokedLock.reason);
    essential('creator clears protection', await protect(alice, 'Welcome.md', false));
    essential('ordinary member regains writing after protection is cleared', await bob.until(state('s.vault.permissionsReady && !s.vault.permissions.find(f => f.path === "Welcome.md")?.readOnly')) && await bob.until(`(async () => !await (${READONLY}))()`));
    await type(bob, ' MEMBER_RESUMED'); essential('ordinary collaborative writing resumes', await alice.until(hasText('MEMBER_RESUMED')));
    const confirmations = (await alice.dialogs()).concat(await bob.dialogs());
    check('native confirmations name device authority and emergency consequences', confirmations.some(d => /Device key:/.test(d.detail || '')) && confirmations.some(d => /All writing stops/.test(d.detail || '')));
    for (const app of apps) check(`${app.name}: no renderer errors`, app.errors().length === 0, app.errors().slice(0, 2).join(' | '));
  } catch (error) {
    check('permission bench completes', false, error.message);
    for (const app of apps) if (app.page) await app.shot(`${app.name}-failure`).catch(() => {});
  } finally {
    for (const app of apps) { await app.quit(); await fsp.writeFile(path.join(OUT, `${app.name}-app.log`), app.output); }
    await testnet.destroy();
    await fsp.writeFile(OUT + '.jsonl', results.map(result => JSON.stringify(result)).join('\n') + '\n');
    await fsp.rm(base, { recursive: true, force: true });
    const failed = results.filter(result => !result.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Artifacts: ${OUT}`);
    process.exit(failed ? 1 : 0);
  }
})();
