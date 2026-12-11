#!/usr/bin/env node
'use strict';
/* Real Electron layout and coordinate clicks, on disposable notes and preferences.
 * Run with npm run smoke:pointer, or --app /path/to/Integra.app/Contents/MacOS/Integra.
 * DOM text alone misses this bug: block-widget margins can leave CodeMirror's height map
 * shorter than the rendered page, so clicks in the space after text select the next line.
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
    if (message.error) call.reject(new Error(JSON.stringify(message.error)));
    else call.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  return { send, js, close: () => socket.close() };
}
async function until(check, label) {
  for (let n = 0; n < 150; n++) { if (await check()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-pointer-smoke-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile);
  const body = Array.from({ length: 90 }, (_, i) => `Line ${i + 1}: pointer fixture.`).join('\n');
  const properties = '---\ncategory: Pointer fixture\ncomplete: false\n---\n\n';
  const table = '| Name | Count |\n| --- | --- |\n| Alpha | 2 |\n\n';
  const embed = '![[Excerpt]]\n\n';
  const diagram = '```mermaid\ngraph LR\n  A --> B\n```\n\n';
  const wrapped = 'A long inline title that wraps onto several lines in the editor to verify its measured height';
  const cases = [
    ['Plain', '# Plain\n\n', null],
    ['Properties', properties, '.properties'],
    ['Table', '# Table\n\n' + table, '.cm-table'],
    ['Embed', '# Embed\n\n' + embed, '.cm-embed-note'],
    ['Diagram', '# Diagram\n\n' + diagram, '.cm-diagram svg'],
    [wrapped, properties + table + embed + diagram, '.cm-diagram svg'],
  ];
  await fs.writeFile(path.join(vault, 'Excerpt.md'), '# Excerpt\n\nEmbedded fixture text.');
  for (const [name, prefix] of cases) await fs.writeFile(path.join(vault, `${name}.md`), prefix + body);
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: {} }));
  const port = await freePort(), appIndex = process.argv.indexOf('--app');
  const executable = appIndex < 0 ? path.join(ROOT, 'node_modules/.bin/electron') : process.argv[appIndex + 1];
  assert.ok(executable, '--app needs an executable path');
  const child = spawn(executable, [...(appIndex < 0 ? ['.'] : []), '--vault', vault, '--open', 'Plain.md',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--use-mock-keychain', '--assistant-demo'],
  { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', page, clicks = 0, lines = 0;
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  try {
    let target;
    await until(async () => {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('index.html')); }
      catch { /* app starting */ }
      return Boolean(target);
    }, 'vault window');
    page = await session(target.webSocketDebuggerUrl);
    await until(() => page.js("Boolean(document.querySelector('.cm-content') && document.querySelector('.row[data-path=\"Plain.md\"]'))"), 'editor mounted');
    await page.js(`(async () => {
      const { EditorView } = await import('@codemirror/view');
      window.pointerView = () => EditorView.findFromDOM(document.querySelector('.cm-editor'));
      window.pointerSettled = async () => {
        await document.fonts.ready;
        pointerView().requestMeasure();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      };
      window.pointerGeometry = () => {
        const view = pointerView(), host = document.querySelector('.editor-host').getBoundingClientRect();
        return [...view.contentDOM.querySelectorAll('.cm-line')].filter(el => /^Line \\d+:/.test(el.textContent)).map(el => {
          const rect = el.getBoundingClientRect(), from = view.posAtDOM(el), block = view.lineBlockAt(from);
          const x = rect.right - 4, y = rect.top + rect.height / 2, hit = view.posAtCoords({ x, y });
          return { text: view.state.doc.lineAt(from).text, x, y, delta: rect.top - view.documentTop - block.top,
            hitText: hit === null ? null : view.state.doc.lineAt(hit).text };
        }).filter(line => line.y > host.top + 5 && line.y < host.bottom - 5);
      };
      await pointerSettled();
      return true;
    })()`);
    for (const [name, , selector] of cases) {
      await page.js(`document.querySelector('.row[data-path=' + CSS.escape(${JSON.stringify(name + '.md')}) + ']').click(), true`);
      await until(() => page.js(`document.querySelector('.row[data-active="true"]')?.dataset.path === ${JSON.stringify(name + '.md')} && pointerView().state.doc.toString().includes('Line 90:')`), name);
      if (selector) await until(() => page.js(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), `${name} rendered`);
      if (name === wrapped) {
        await until(() => page.js("Boolean(document.querySelector('.cm-table') && document.querySelector('.cm-embed-note') && document.querySelector('.inline-title')?.offsetHeight > 35)"), 'combined blocks and wrapped title');
      }
      for (const zoom of [1, 1.3]) {
        await page.js(`document.documentElement.style.setProperty('--zoom', ${JSON.stringify(String(zoom))}); window.dispatchEvent(new Event('integra:title-layout')); true`);
        for (const scroll of [0, 360, 850]) {
          await page.js(`(async () => { document.querySelector('.editor-host').scrollTop = ${scroll}; await pointerSettled(); return true; })()`);
          const geometry = await page.js('pointerGeometry()');
          // The combined blocks can fill the first screen; later scrolls must reach prose.
          if (!geometry.length && name === wrapped && scroll === 0) continue;
          assert.ok(geometry.length, `${name}: no visible lines at scroll ${scroll}`);
          for (const line of geometry) {
            assert.ok(Math.abs(line.delta) < 1, `${name}: ${line.text} is ${line.delta}px away from its measured position`);
            assert.equal(line.hitText, line.text, `${name}: coordinate hit test at ${line.text}`);
            lines++;
          }
          const line = geometry[Math.floor(geometry.length / 2)];
          await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: line.x, y: line.y, button: 'left', clickCount: 1 });
          await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: line.x, y: line.y, button: 'left', clickCount: 1 });
          assert.equal(await page.js('pointerView().state.doc.lineAt(pointerView().state.selection.main.head).text'), line.text, `${name}: click selected the wrong line`);
          clicks++;
        }
      }
      console.log(`ok  ${name}: measured lines and clicks agree before and after scrolling and zoom`);
    }
    assert.ok(!/\[renderer:(error|warning)\]|failed to load/i.test(output), output);
    console.log(`Pointer smoke passed: ${lines} line positions and ${clicks} coordinate clicks.`);
  } finally {
    page?.close();
    const exited = new Promise(resolve => child.once('exit', resolve));
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* exited */ }
    if (child.exitCode === null) await Promise.race([exited, delay(2000)]);
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
