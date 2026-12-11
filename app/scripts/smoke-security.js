#!/usr/bin/env node
'use strict';
// Real Electron, production startup/IPC/preloads, disposable user data and fixture vaults only.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-security-smoke-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile);
  await fs.writeFile(path.join(vault, 'note.md'), '# Fixture\n\nA print fixture with an embedded note.\n\n![[Other]]\n');
  await fs.writeFile(path.join(vault, 'Other.md'), '# Other\n\nEmbedded content.\n');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: {} }));
  const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const child = spawn(path.resolve('node_modules/.bin/electron'), ['.', '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', socket;
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  const connections = [];
  const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json());
  async function connect(filename) {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try { target = (await targets()).find(t => t.type === 'page' && t.url.endsWith('/' + filename)); } catch { /* startup */ }
      if (!target) await delay(100);
    }
    assert.ok(target, `${filename} loaded`);
    socket = new WebSocket(target.webSocketDebuggerUrl); connections.push(socket);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const own = socket, pending = new Map(); let sequence = 0;
    own.onmessage = event => { const response = JSON.parse(event.data); const item = pending.get(response.id); if (item) { clearTimeout(item.timer); pending.delete(response.id); item.resolve(response); } };
    return async expression => {
      const id = ++sequence;
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Evaluation timed out: ' + expression)); }, 30000);
        pending.set(id, { resolve, timer });
        own.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
      return response.result?.result?.value;
    };
  }
  async function waitFor(evaluate, expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression);
  }
  try {
    let evaluate = await connect('launch.html');
    await waitFor(evaluate, "typeof window.launcher?.list === 'function'");
    const listed = await evaluate('window.launcher.list()');
    assert.ok(listed.vaults.some(v => v.root === vault));
    assert.equal((await evaluate(`window.launcher.open(${JSON.stringify(path.join(scratch, 'unknown'))})`)).ok, false);
    assert.deepEqual(await evaluate("({require:typeof require,node:typeof process,writer:typeof window.integra})"), { require: 'undefined', node: 'undefined', writer: 'undefined' });
    assert.equal((await evaluate(`window.launcher.open(${JSON.stringify(vault)})`)).ok, true);
    evaluate = await connect('index.html');
    await waitFor(evaluate, "!!document.querySelector('.cm-editor') && !!window.integra?.vault");
    assert.deepEqual(await evaluate("({require:typeof require,node:typeof process,media:window.integra.vault.mediaDir})"), { require: 'undefined', node: 'undefined', media: 'media' });
    for (const expression of ["window.integra.prefs.set({engineCommand:['/fixture/arbitrary']})", "window.integra.assistant.settings({settings:{trace_path:'/outside'}})", `window.integra.vault.open(${JSON.stringify(path.join(scratch, 'unknown'))})`]) {
      const refused = await evaluate(`(async()=>{try{await ${expression};return false;}catch{return true;}})()`); assert.equal(refused, true);
    }
    assert.equal(await evaluate("(async()=> (await navigator.permissions.query({name:'clipboard-write'})).state)()"), 'granted');
    assert.equal(await evaluate("(async()=> (await navigator.permissions.query({name:'clipboard-read'})).state)()"), 'denied');
    const pdf = await evaluate("(async()=>{const bytes=await window.integra.pdf.preview('note.md',{});return {size:bytes.length,header:Array.from(bytes.slice(0,5))};})()");
    assert.ok(pdf.size > 1000); assert.deepEqual(pdf.header, [37, 80, 68, 70, 45]);
    const print = await connect('print.html');
    assert.deepEqual(await print("Object.keys(window.integra.vault).sort()"), ['read', 'tree']);
    assert.equal(await print("typeof window.integra.assistant"), 'undefined');
    assert.ok((await print("window.integra.vault.read('Other.md')")).content.includes('Embedded content'));
    assert.ok(!/\[(renderer|launcher|print):(error|warning)\]/.test(output), output);
    console.log('Security smoke passed: launcher, sandboxed preload, restricted settings/vault roots, PDF and print reads.');
  } finally {
    for (const connection of connections) connection.close();
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(3000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await fs.rm(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
