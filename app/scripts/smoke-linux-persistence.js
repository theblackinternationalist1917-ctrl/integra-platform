#!/usr/bin/env node
'use strict';
// Two real packaged launches in the same private profile and disposable Secret Service.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitMs = Number(process.env.INTEGRA_SMOKE_WAIT_MS || 30000);

(async () => {
  assert.equal(process.platform, 'linux'); assert.ok(process.env.INTEGRA_APP);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-persistence-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.writeFile(path.join(vault, 'Note.md'), '# Persistence\n');
  const processes = [], sockets = []; let output = '';
  async function launch() {
    const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port; await new Promise(resolve => server.close(resolve));
    const child = spawn(process.env.INTEGRA_APP, ['--vault', vault, '--open', 'Note.md',
      '--password-store=gnome-libsecret', '--disable-gpu', '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
      { cwd: '/tmp', detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    processes.push(child); child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    let target; const end = Date.now() + waitMs;
    while (!target && Date.now() < end) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('/index.html')); } catch { /* starting */ }
      if (!target) await delay(100);
    }
    assert.ok(target, 'packaged renderer loaded');
    const socket = new WebSocket(target.webSocketDebuggerUrl); sockets.push(socket);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let sequence = 0; const pending = new Map();
    socket.onmessage = event => {
      const result = JSON.parse(event.data), item = pending.get(result.id);
      if (item) { pending.delete(result.id); clearTimeout(item.timer); item.resolve(result); }
    };
    const evaluate = async expression => {
      const result = await new Promise((resolve, reject) => {
        const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('Renderer request timed out')); }, waitMs);
        pending.set(id, { resolve, timer });
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
      return result.result?.result?.value;
    };
    const close = async () => {
      await evaluate('setTimeout(()=>window.close(),10); true');
      const deadline = Date.now() + waitMs;
      while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(100);
      assert.equal(child.exitCode, 0, 'graceful packaged exit'); socket.close();
    };
    const ready = Date.now() + waitMs;
    while (Date.now() < ready) {
      if (await evaluate("typeof window.integra === 'object' && document.querySelector('#crumb')?.textContent === 'Note.md' && Boolean(document.querySelector('.cm-editor'))"))
        return { evaluate, close };
      await delay(100);
    }
    throw new Error('Packaged editor did not finish loading');
  }
  try {
    const first = await launch(), secret = 'sk-persistence-' + crypto.randomBytes(16).toString('hex');
    const saved = await first.evaluate(`integra.assistant.credentials('credentials.set',{name:'OPENCODE_GO_API_KEY',value:${JSON.stringify(secret)}})`);
    assert.equal(saved.credentials.OPENCODE_GO_API_KEY, true);
    const file = path.join(profile, 'credentials.json'), sealed = await fs.readFile(file);
    const entry = JSON.parse(sealed).OPENCODE_GO_API_KEY;
    assert.equal(typeof entry.encrypted, 'string'); assert.equal(entry.host, 'opencode.ai');
    assert.ok(!sealed.includes(Buffer.from(secret))); assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    await first.close();
    const second = await launch();
    assert.equal((await second.evaluate("integra.assistant.credentials('credentials.status')")).credentials.OPENCODE_GO_API_KEY, true);
    // This handler decrypts endpoint-bound credentials before launching the bundled engine.
    assert.equal((await second.evaluate("integra.assistant.verifier('verifier.status')")).local_ready, true);
    assert.deepEqual(await fs.readFile(file), sealed, 'relaunch keeps the same encrypted key');
    await second.close(); assert.ok(!output.includes(secret), 'credentials never reach logs');
    console.log('Packaged credentials persisted, decrypted and retained their endpoint binding across two launches.');
  } catch (error) { process.stderr.write(output); throw error; }
  finally {
    for (const socket of sockets) socket.close();
    for (const child of processes) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }
    await delay(300); await fs.rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
