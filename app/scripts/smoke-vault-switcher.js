#!/usr/bin/env node
'use strict';
/* Exercise the footer picker in real Electron, using disposable vaults and preferences.
 * node scripts/smoke-vault-switcher.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function session(url) {
  const socket = new WebSocket(url), pending = new Map();
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  socket.onmessage = event => {
    const message = JSON.parse(event.data), call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id); clearTimeout(call.timer);
    if (message.error) call.reject(new Error(JSON.stringify(message.error))); else call.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  return { js, send, close: () => socket.close() };
}
async function until(check, label) {
  for (let n = 0; n < 150; n++) { if (await check()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}
async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-picker-'));
  const roots = ['ICA Vault', 'Research Notes', 'Writing'].map(name => path.join(scratch, name));
  const profile = path.join(scratch, 'profile'); await fs.mkdir(profile);
  for (const [i, root] of roots.entries()) {
    await fs.mkdir(root); await fs.writeFile(path.join(root, `Note ${i + 1}.md`), `# Vault ${i + 1}\n\nOriginal note.\n`);
  }
  await fs.mkdir(path.join(roots[0], 'Archive'));
  const incoming = path.join(scratch, 'Incoming.md');
  await fs.writeFile(incoming, '# Imported note\n');
  const incomingFolder = path.join(scratch, 'Reading');
  await fs.mkdir(path.join(incomingFolder, 'Nested'), { recursive: true });
  await fs.writeFile(path.join(incomingFolder, 'Nested', 'Book.md'), '# Book\n');
  // One missing and one hostile-looking name exercise readable errors and safe text rendering.
  const missing = path.join(scratch, 'Unavailable vault');
  const unusual = path.join(scratch, '<img onerror=alert(1)>');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [...roots.slice(0, 2), missing, unusual], prefs: {} }));
  const port = await freePort(), inspector = await freePort();
  const child = spawn(path.join(ROOT, 'node_modules/.bin/electron'), ['.', '--vault', roots[0], '--open', 'Note 1.md',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--inspect=${inspector}`, '--use-mock-keychain', '--assistant-demo'],
  { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', page, mainSession;
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  try {
    let target, mainTarget;
    await until(async () => {
      try { target ||= (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('index.html')); } catch { /* starting */ }
      try { mainTarget ||= (await (await fetch(`http://127.0.0.1:${inspector}/json/list`)).json())[0]; } catch { /* starting */ }
      return target && mainTarget;
    }, 'Electron');
    page = await session(target.webSocketDebuggerUrl); mainSession = await session(mainTarget.webSocketDebuggerUrl);
    await mainSession.js(`(() => {
      const { dialog, shell } = process.mainModule.require('electron');
      globalThis.pickerAnswers = { response: 1, root: ${JSON.stringify(roots[2])}, canceled: false, calls: 0, finderPaths: [] };
      dialog.showMessageBox = async () => { pickerAnswers.calls++; return { response: pickerAnswers.response }; };
      dialog.showOpenDialog = async () => ({ canceled: pickerAnswers.canceled, filePaths: [pickerAnswers.root] });
      shell.openPath = async target => { pickerAnswers.finderPaths.push(target); return ''; };
      return true;
    })()`);
    await until(() => page.js("document.querySelector('#vault-name')?.textContent === 'ICA Vault' && !!document.querySelector('.cm-content')"), 'vault name and editor');
    await page.js(`(async () => {
      const { EditorView } = await import('@codemirror/view');
      window.pickerView = () => EditorView.findFromDOM(document.querySelector('.cm-editor'));
      return true;
    })()`);
    const opened = () => page.js("document.querySelector('#vault-menu').matches(':popover-open')");
    const open = async () => {
      await page.js("document.querySelector('#vault-switcher').click(); true");
      await until(async () => await opened() && await page.js("!document.querySelector('.vault-menu-status')"), 'menu loaded');
    };
    const choose = root => page.js(`([...document.querySelectorAll('.vault-menu-item')].find(item => item.title === ${JSON.stringify(root)})).click(); true`);
    const key = async value => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: value });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: value });
    };

    await open();
    assert.equal(await page.js("document.querySelector('[aria-checked=true]').title"), roots[0]);
    assert.equal(await page.js("document.querySelectorAll('#vault-menu img').length"), 0);
    await key('End');
    assert.equal(await page.js('document.activeElement.textContent'), 'Open as vault');
    await key('Home');
    assert.equal(await page.js('document.activeElement.title'), roots[0]);
    await key('ArrowDown');
    assert.equal(await page.js('document.activeElement.title'), roots[1]);
    await key('Escape');
    assert.equal(await opened(), false);
    assert.equal(await page.js('document.activeElement.id'), 'vault-switcher');
    await open();
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 80, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 80, button: 'left', clickCount: 1 });
    await until(async () => !await opened(), 'outside click dismisses menu');
    console.log('ok  vault labels, current marker, safe text, keyboard navigation, Escape and outside click');

    const coordinates = selector => page.js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const externalDrop = async (selector, paths, expand = false) => {
      const point = await coordinates(selector), data = { items: [], files: paths, dragOperationsMask: 1 };
      await page.send('Input.dispatchDragEvent', { type: 'dragEnter', ...point, data });
      await page.send('Input.dispatchDragEvent', { type: 'dragOver', ...point, data });
      assert.equal(await page.js("document.querySelector('#panel-left').classList.contains('is-drop-target')"), true);
      if (expand) await until(() => page.js("document.querySelector('.row[data-path=\"Archive\"]').dataset.collapsed === 'false'"), 'folder expands on hover');
      await page.send('Input.dispatchDragEvent', { type: 'drop', ...point, data });
      await until(() => page.js("!document.querySelector('#panel-left').hasAttribute('aria-busy')"), 'drop finished');
    };
    await externalDrop('.sidebar-footer', [incoming, incomingFolder]);
    await until(() => page.js("!!document.querySelector('.row[data-path=\"Incoming.md\"]') && !!document.querySelector('.row[data-path=\"Reading\"]')"), 'root imports visible');
    assert.equal(await fs.readFile(path.join(roots[0], 'Incoming.md'), 'utf8'), '# Imported note\n');
    assert.equal(await fs.readFile(path.join(roots[0], 'Reading', 'Nested', 'Book.md'), 'utf8'), '# Book\n');
    await externalDrop('.sidebar-footer', [incoming]);
    assert.equal(await fs.readFile(path.join(roots[0], 'Incoming 2.md'), 'utf8'), '# Imported note\n');
    assert.equal(await fs.readFile(incoming, 'utf8'), '# Imported note\n');
    await page.js("document.querySelector('#tree-collapse').click(); true");
    await externalDrop('.row[data-path="Archive"]', [incoming], true);
    assert.equal(await fs.readFile(path.join(roots[0], 'Archive', 'Incoming.md'), 'utf8'), '# Imported note\n');
    await page.js(`(() => {
      const data = new DataTransfer();
      data.setData('application/x-integra-paths', JSON.stringify(['Reading']));
      document.querySelector('.row[data-path="Archive"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      return true;
    })()`);
    await until(() => page.js("!!document.querySelector('.row[data-path=\"Archive/Reading\"]')"), 'internal folder move');
    assert.equal(await fs.readFile(path.join(roots[0], 'Archive', 'Reading', 'Nested', 'Book.md'), 'utf8'), '# Book\n');
    assert.equal(await fs.access(path.join(roots[0], 'Reading')).then(() => true, () => false), false);
    assert.equal(await page.js("document.querySelector('#panel-left').classList.contains('is-drop-target')"), false);
    console.log('ok  Finder files and nested folders copy to the sidebar root or hovered folder; duplicates preserve files; internal folders move');

    // Opening Finder never switches the vault; its button turns red on hover.
    await page.js("document.querySelector('#vault-open-folder').click(); true");
    await until(async () => await mainSession.js('pickerAnswers.finderPaths.at(-1)') === roots[0], 'Finder opens current vault');
    const folderPoint = await coordinates('#vault-open-folder');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...folderPoint });
    await until(() => page.js("getComputedStyle(document.querySelector('#vault-open-folder')).color === 'rgb(200, 16, 46)'"), 'red hover');
    assert.equal(await page.js("document.querySelector('#vault-name').textContent"), 'ICA Vault');
    console.log('ok  folder button opens Finder at the current vault and turns red on hover');

    // A normal pending edit must land in the original vault before the selection changes.
    const saved = '\nSaved before switching.';
    await page.js(`pickerView().dispatch({ changes: { from: pickerView().state.doc.length, insert: ${JSON.stringify(saved)} } }); true`);
    await open(); await choose(roots[1]);
    await until(() => page.js("document.querySelector('#vault-name').textContent === 'Research Notes' && !!document.querySelector('.row[data-path=\"Note 2.md\"]')"), 'second vault');
    assert.ok((await fs.readFile(path.join(roots[0], 'Note 1.md'), 'utf8')).endsWith(saved));
    assert.equal((await fs.readFile(path.join(roots[1], 'Note 2.md'), 'utf8')).includes(saved), false);
    await open(); assert.equal(await page.js("document.querySelector('[aria-checked=true]').title"), roots[1]);
    console.log('ok  pending edits save in the original vault; files and current marker follow the new vault');

    await mainSession.js('pickerAnswers.response = 0; true'); await choose(roots[0]);
    await until(() => page.js("document.querySelector('.vault-menu-status')?.textContent.includes('cancelled')"), 'cancelled switch');
    assert.equal(await page.js("document.querySelector('#vault-name').textContent"), 'Research Notes');
    await mainSession.js('pickerAnswers.response = 1; true');
    await choose(missing);
    await until(() => page.js("document.querySelector('.vault-menu-status')?.textContent.includes('ENOENT')"), 'missing vault error');
    assert.equal(await page.js("document.querySelector('#vault-name').textContent"), 'Research Notes');
    await key('Escape'); await open();
    await page.js("[...document.querySelectorAll('.vault-menu-item')].at(-1).click(); true");
    await until(() => page.js("document.querySelector('#vault-name').textContent === 'Writing' && !!document.querySelector('.row[data-path=\"Note 3.md\"]')"), 'folder picker');
    await mainSession.js('pickerAnswers.canceled = true; true');
    await open(); await page.js("[...document.querySelectorAll('.vault-menu-item')].at(-1).click(); true");
    await until(async () => !await opened(), 'cancelled folder picker');
    assert.equal(await page.js("document.querySelector('#vault-name').textContent"), 'Writing');
    console.log('ok  cancelled switches, missing folders and opening another vault');

    // A conflicting autosave must keep the buffer on screen and prevent any vault IPC.
    await page.js("document.querySelector('.row[data-path=\"Note 3.md\"]').click(); true");
    await until(() => page.js("pickerView().state.doc.toString().includes('Original note.')"), 'third note');
    await fs.writeFile(path.join(roots[2], 'Note 3.md'), '# External edit\n');
    await page.js("pickerView().dispatch({ changes: { from: pickerView().state.doc.length, insert: '\\nUnsaved edit.' } }); true");
    const callsBefore = await mainSession.js('pickerAnswers.calls');
    await open(); await choose(roots[0]);
    await until(() => page.js("document.querySelector('.vault-menu-status')?.textContent.includes('resolve the current note')"), 'conflict stops switch');
    assert.equal(await mainSession.js('pickerAnswers.calls'), callsBefore);
    assert.equal(await page.js("document.querySelector('#vault-name').textContent"), 'Writing');
    assert.equal(await fs.readFile(path.join(roots[2], 'Note 3.md'), 'utf8'), '# External edit\n');
    assert.ok(await page.js("pickerView().state.doc.toString().includes('Unsaved edit.')"));
    console.log('ok  conflicting note saves keep the buffer and prevent vault switching');

    await key('Escape');
    await page.js("document.documentElement.style.setProperty('--left-width', '160px'); true");
    await open();
    const geometry = await page.js(`(() => {
      const menu = document.querySelector('#vault-menu').getBoundingClientRect();
      const footer = document.querySelector('.sidebar-footer').getBoundingClientRect();
      const settings = document.querySelector('#settings').getBoundingClientRect();
      const button = document.querySelector('#vault-switcher').getBoundingClientRect();
      const folder = document.querySelector('#vault-open-folder').getBoundingClientRect();
      return { left: menu.left, right: menu.right, top: menu.top, bottom: menu.bottom, footerTop: footer.top,
        overlap: button.right > folder.left || folder.right > settings.left,
        buttonRight: settings.right, footerRight: footer.right, viewport: innerWidth };
    })()`);
    assert.ok(geometry.left >= 8 && geometry.right <= geometry.viewport - 8 && geometry.top >= 8 && geometry.bottom < geometry.footerTop);
    assert.equal(geometry.overlap, false); assert.ok(geometry.buttonRight <= geometry.footerRight);
    await key('Escape');
    await page.js("document.documentElement.style.setProperty('--left-width', '240px'); true");
    await open();
    await page.js("window.integra.vault.writeForce('Note 3.md', pickerView().state.doc.toString())");
    await choose(roots[0]);
    await until(() => page.js("document.querySelector('#vault-name').textContent === 'ICA Vault'"), 'switch after resolving conflict');
    await open();
    const screenshot = path.join(ROOT, 'node_modules/.cache/vault-switcher.png');
    await fs.mkdir(path.dirname(screenshot), { recursive: true });
    const clip = await page.js(`(() => { const m = document.querySelector('#vault-menu').getBoundingClientRect(), f = document.querySelector('.sidebar-footer').getBoundingClientRect();
      return { x: 0, y: m.top - 16, width: Math.max(m.right, f.right) + 16, height: f.bottom - m.top + 16, scale: 2 }; })()`);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip });
    await fs.writeFile(screenshot, Buffer.from(data, 'base64'));
    // Conflict diagnostics above are expected; module failures and other renderer errors are not.
    assert.ok(!/\[renderer:error\]|failed to load/i.test(output), output);
    console.log(`Vault switcher smoke passed. Screenshot: ${screenshot}`);
  } finally {
    page?.close(); mainSession?.close();
    const exited = new Promise(resolve => child.once('exit', resolve));
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    if (child.exitCode === null) await Promise.race([exited, delay(2000)]);
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
