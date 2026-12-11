#!/usr/bin/env node
'use strict';
// Real packaged instances and native confirmations on an isolated X11 desktop/local DHT.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const testnet = require('hyperdht/testnet');
const delay = ms => new Promise(r => setTimeout(r, ms));
const waitMs = Number(process.env.INTEGRA_SMOKE_WAIT_MS || 30000);
async function until(check, label) {
  const end = Date.now() + waitMs;
  while (Date.now() < end) { if (await check()) return; await delay(100); }
  throw new Error('Timed out: ' + label);
}
const xdo = (...args) => execFileSync('xdotool', args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const windows = pid => { try { return xdo('search', '--onlyvisible', '--pid', String(pid)).split('\n'); } catch { return []; } };
const isDialog = id => {
  try { return execFileSync('xprop', ['-id', id, '_NET_WM_WINDOW_TYPE'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).includes('_NET_WM_WINDOW_TYPE_DIALOG'); }
  catch { return false; }
};
async function newWindow(pid, before) {
  let id;
  await until(() => { id = windows(pid).find(w => !before.includes(w) && isDialog(w)); return id; }, 'native confirmation');
  xdo('windowactivate', '--sync', id); return id;
}
function button(id, right) {
  const geometry = xdo('getwindowgeometry', '--shell', id);
  const width = Number(/^WIDTH=(\d+)$/m.exec(geometry)?.[1]), height = Number(/^HEIGHT=(\d+)$/m.exec(geometry)?.[1]);
  assert.ok(width > 100 && height > 50, 'native dialog geometry');
  xdo('mousemove', '--window', id, String(Math.round(width * (right ? .75 : .25))), String(height - 18), 'click', '1');
}
async function client(port, page) {
  let target;
  await until(async () => {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('/' + page)); } catch { /* starting */ }
    return target;
  }, page);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0; const pending = new Map();
  socket.onmessage = event => {
    const result = JSON.parse(event.data), item = pending.get(result.id);
    if (item) { pending.delete(result.id); clearTimeout(item.timer); item.resolve(result); }
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, waitMs);
    pending.set(id, { resolve, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
    return response.result?.result?.value;
  };
  return { evaluate, send, close: () => socket.close() };
}
async function confirm(instance, expression) {
  await until(() => windows(instance.pid).length, 'visible main window');
  const before = windows(instance.pid);
  await instance.c.evaluate(`window.__confirmation=null; (${expression}).then(v=>window.__confirmation={ok:true,value:v},e=>window.__confirmation={ok:false,error:e.message}); true`);
  const id = await newWindow(instance.pid, before);
  button(id, true);
  await until(() => instance.c.evaluate('window.__confirmation'), expression);
  const result = await instance.c.evaluate('window.__confirmation'); assert.equal(result.ok, true, result.error);
  return result.value;
}
(async () => {
  assert.equal(process.platform, 'linux'); assert.ok(process.env.INTEGRA_APP);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-desktop-smoke-'));
  const dht = await testnet(3, { host: '127.0.0.1' }), instances = [], clients = [];
  const env = { ...process.env, INTEGRA_DHT_HOST: '127.0.0.1', INTEGRA_DHT_BOOTSTRAP: dht.bootstrap.map(b => `${b.host}:${b.port}`).join(',') };
  async function launch(name, args) {
    const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port; await new Promise(r => server.close(r));
    const profile = path.join(scratch, name + '-profile');
    const executable = name === 'bob' && process.env.INTEGRA_LITE_APP ? process.env.INTEGRA_LITE_APP : process.env.INTEGRA_APP;
    const child = spawn(executable, [...args, '--use-fake-device-for-media-stream', '--password-store=gnome-libsecret', '--disable-gpu', '--user-data-dir=' + profile,
      '--remote-debugging-port=' + port], { cwd: '/tmp', env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const instance = { child, port, profile, executable, output: '' }; instances.push(instance);
    child.stdout.on('data', d => { instance.output += d; }); child.stderr.on('data', d => { instance.output += d; });
    return instance;
  }
  async function connect(instance, page) {
    instance.c = await client(instance.port, page); clients.push(instance.c);
    // AppImage's runtime can remain the parent of Electron. Native dialogs belong to Electron.
    for (const pid of (await fs.readdir('/proc')).filter(value => /^\d+$/.test(value))) {
      try {
        const command = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
        const executable = await fs.readlink(`/proc/${pid}/exe`);
        // process.title may flatten argv. The executable link and unique CDP port remain reliable.
        if (/\/integra(?:-lite)?$/.test(executable) && !command.includes('--type=') && new RegExp('(?:\\0|\\s)--remote-debugging-port=' + instance.port + '(?:\\0|\\s|$)').test(command)) instance.pid = Number(pid);
      } catch { /* a process exited */ }
    }
    assert.ok(instance.pid, 'packaged Electron process'); return instance.c;
  }
  async function request(instance, arg) {
    const child = spawn(instance.executable, [arg, '--password-store=gnome-libsecret', '--disable-gpu', '--user-data-dir=' + instance.profile],
      { cwd: '/tmp', env, stdio: 'ignore' });
    await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error('Desktop request exited ' + code))); });
  }
  try {
    if (process.env.INTEGRA_SMOKE_COLD_ONLY) {
      const root = path.join(scratch, 'Cold vault'); await fs.mkdir(root);
      await fs.writeFile(path.join(root, 'Cold.md'), '# Cold\n');
      const file = path.join(scratch, 'Cold.integraplan');
      await fs.writeFile(file, zlib.gzipSync(JSON.stringify({ format: 'integra.plan', version: 1,
        plan: { title: 'Cold desktop import', goals: [{ title: 'Read', kind: 'task' }] }, files: [] })));
      const cold = await launch('cold', ['--vault', root, '--open', 'Cold.md', file]); await connect(cold, 'index.html');
      let dialog;
      await until(() => { dialog = windows(cold.pid).find(isDialog); return dialog; }, 'cold import confirmation');
      assert.equal((await cold.c.evaluate('integra.goals.list()')).length, 0);
      xdo('windowactivate', '--sync', dialog); button(dialog, false);
      await until(async () => (await cold.c.evaluate('integra.goals.list()')).some(p => p.title === 'Cold desktop import'), 'cold plan import');
      console.log('Cold plan file waited for native confirmation, then imported.'); return;
    }
    const aliceRoot = path.join(scratch, 'Reading group'); await fs.mkdir(aliceRoot);
    await fs.writeFile(path.join(aliceRoot, 'Welcome.md'), '# Welcome\n');
    const alice = await launch('alice', ['--vault', aliceRoot, '--open', 'Welcome.md']); await connect(alice, 'index.html');
    await until(() => alice.c.evaluate("document.querySelector('#crumb')?.textContent === 'Welcome.md'"), 'Alice editor');
    await confirm(alice, "integra.collab.share('Alice')");
    const invite = execFileSync('xclip', ['-selection', 'clipboard', '-o'], { encoding: 'utf8', timeout: 10000 }).trim();
    // The clipboard carries the bare invite code (keys.js, since the codes replaced links); the
    // argv path still reads the `integra://join/<code>` link, so the launch is handed the link that
    // a click on that code would make. Both forms are the app's own, and both must keep working.
    assert.match(invite, /^[A-Za-z0-9_-]{40,}$/, 'a bare invite code on the clipboard');
    const link = `integra://join/${invite}`;
    console.log('Native share confirmation passed.');
    const bob = await launch('bob', [link]); await connect(bob, 'launch.html');
    await until(() => bob.c.evaluate(`document.querySelector('#join-invite')?.value === ${JSON.stringify(link)}`), 'cold invitation confirmation page');
    assert.equal(await fs.stat(path.join(scratch, 'Bob copy')).catch(() => null), null, 'invite did not join automatically');
    await until(() => windows(bob.pid).length, 'visible join page');
    const bobRoot = path.join(scratch, 'Bob copy'), before = windows(bob.pid);
    await bob.c.evaluate(`launcher.join(${JSON.stringify(link)},'Bob').then(result=>window.__joinResult=result,e=>window.__joinError=e.message); true`);
    const save = await newWindow(bob.pid, before);
    await delay(300); // GTK's name field must finish receiving focus before typing.
    xdo('key', 'ctrl+a'); xdo('type', '--clearmodifiers', bobRoot);
    xdo('key', 'Tab'); // Close GTK's path completion before activating its Save button.
    await delay(300);
    if (process.env.INTEGRA_SMOKE_DIALOG_SHOT) execFileSync('scrot', [process.env.INTEGRA_SMOKE_DIALOG_SHOT]);
    const geometry = xdo('getwindowgeometry', '--shell', save);
    xdo('mousemove', '--window', save, String(Number(/^WIDTH=(\d+)$/m.exec(geometry)[1]) - 45),
      String(Number(/^HEIGHT=(\d+)$/m.exec(geometry)[1]) - 25), 'click', '1');
    await until(async () => {
      if (!windows(bob.pid).includes(save)) return true;
      xdo('mousemove', '--window', save, String(Number(/^WIDTH=(\d+)$/m.exec(geometry)[1]) - 45),
        String(Number(/^HEIGHT=(\d+)$/m.exec(geometry)[1]) - 25), 'click', '1');
      await delay(500); return false;
    }, 'native folder chooser accepted the path');
    try { await connect(bob, 'index.html'); }
    catch (error) { console.error('Join result', await bob.c.evaluate('window.__joinResult || window.__joinError')); throw error; }
    await until(async () => (await fs.readFile(path.join(bobRoot, 'Welcome.md'), 'utf8').catch(() => '')) === '# Welcome\n', 'initial vault synchronization');
    await until(async () => (await alice.c.evaluate('integra.collab.state()')).vault?.members.length === 2, 'member presence');
    await until(async () => (await bob.c.evaluate("integra.collab.permissions('Welcome.md')")).writable, 'verified member write authority');
    await fs.writeFile(path.join(bobRoot, 'Welcome.md'), '# Welcome\n\nBob on Linux.\n');
    await until(async () => (await fs.readFile(path.join(aliceRoot, 'Welcome.md'), 'utf8')).includes('Bob on Linux.'), 'Bob edit synchronization');
    if (process.env.INTEGRA_SMOKE_VOICE) {
      for (const [sender, receiver] of [[alice, bob], [bob, alice]]) {
        await confirm(sender, 'integra.voice.authorize()');
        const clip = await sender.c.evaluate(`(async()=>{
          const stream=await navigator.mediaDevices.getUserMedia({audio:true});
          try {const chunks=[],recorder=new MediaRecorder(stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:24000});
            const stopped=new Promise(resolve=>{recorder.ondataavailable=e=>chunks.push(e.data);recorder.onstop=resolve;});
            recorder.start();await new Promise(r=>setTimeout(r,1200));recorder.stop();await stopped;
            return (await import('./js/voiceRecorder.js')).clipData(new Blob(chunks,{type:'audio/webm'}),1200);
          } finally {stream.getTracks().forEach(t=>t.stop());await integra.voice.release();}
        })()`);
        const context=await sender.c.evaluate('integra.collab.chat()'),id=require('node:crypto').randomBytes(16).toString('hex');
        assert.equal(context.blocked,'');
        await sender.c.evaluate(`integra.collab.voice(${JSON.stringify({id,vault:context.vault,channel:'',voice:clip,context:context.voiceContext})})`);
        await until(async()=> (await receiver.c.evaluate('integra.collab.chat()')).messages.some(m=>m.id===id&&m.voice?.data===clip.data),'cross-product voice note');
      }
      console.log('Packaged full/Lite voice notes passed in both directions with real MediaRecorder audio.');
    }
    await confirm(alice, "integra.collab.setReadOnly('Welcome.md',true)");
    await until(async () => (await bob.c.evaluate("integra.collab.permissions('Welcome.md')")).readOnly, 'signed read-only permission');
    assert.equal((await bob.c.evaluate("integra.collab.permissions('Welcome.md')")).writable, false);
    console.log('Two packaged instances passed: local DHT, membership, edits and signed read-only permissions.');
    await request(bob, link); await connect(bob, 'launch.html');
    await until(() => bob.c.evaluate(`document.querySelector('#join-invite')?.value === ${JSON.stringify(link)}`), 'running invitation confirmation page');
    assert.equal(instances.length, 2);
    const planFile = path.join(scratch, 'Desktop.integraplan');
    const pkg = title => zlib.gzipSync(JSON.stringify({ format: 'integra.plan', version: 1, exported: '2026-10-04',
      plan: { title, goals: [{ title: 'Read', kind: 'task' }], sources: [] }, files: [] }));
    await fs.writeFile(planFile, pkg('Running desktop import'));
    const importBefore = windows(alice.pid); await request(alice, planFile);
    const importDialog = await newWindow(alice.pid, importBefore);
    assert.ok(!(await alice.c.evaluate('integra.goals.list()')).some(p => p.title === 'Running desktop import'), 'plan waits for confirmation');
    button(importDialog, false);
    await until(async () => (await alice.c.evaluate('integra.goals.list()')).some(p => p.title === 'Running desktop import'), 'running plan import');
    await fs.writeFile(planFile, pkg('Cold desktop import'));
    const coldRoot = path.join(scratch, 'Cold vault'); await fs.mkdir(coldRoot);
    await fs.writeFile(path.join(coldRoot, 'Cold.md'), '# Cold\n');
    const cold = await launch('cold-plan', ['--vault', coldRoot, '--open', 'Cold.md', planFile]); await connect(cold, 'index.html');
    let coldDialog;
    await until(() => { coldDialog = windows(cold.pid).find(isDialog); return coldDialog; }, 'cold import confirmation');
    assert.ok(!(await cold.c.evaluate('integra.goals.list()')).some(p => p.title === 'Cold desktop import'));
    xdo('windowactivate', '--sync', coldDialog); button(coldDialog, false);
    await until(async () => (await cold.c.evaluate('integra.goals.list()')).some(p => p.title === 'Cold desktop import'), 'cold plan import');
    console.log('Cold and running invitations and .integraplan files entered their confirmation flows.');
  } catch (error) {
    for (const instance of instances) process.stderr.write(instance.output);
    throw error;
  } finally {
    for (const c of clients) c.close();
    for (const { child } of instances) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }
    await dht.destroy(); await delay(300); await fs.rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
