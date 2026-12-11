#!/usr/bin/env node
'use strict';
// Real Electron + real v2 engine, using only its explicit offline demonstration mode.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const net = require('node:net');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitSteps = Math.ceil(Number(process.env.INTEGRA_SMOKE_WAIT_MS || 10000) / 100);
(async () => {
  if (!process.env.INTEGRA_ENGINE && !process.env.INTEGRA_APP) throw new Error('Set INTEGRA_ENGINE or INTEGRA_APP');
  if (process.env.INTEGRA_ENGINE) assert.ok((await fs.stat(process.env.INTEGRA_ENGINE)).isFile(), 'INTEGRA_ENGINE must name the executable');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-gui-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'note.md'), 'Alpha is the project name.\n');
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  // GUI keys stay in the fixture profile; on macOS isolate the legacy runtime Keychain fallback too.
  // Windows keeps keys with DPAPI in the fixture profile and has no Keychain to isolate.
  const keychain = path.join(scratch, 'fixture.keychain-db');
  const security = (...args) => require('node:child_process').execFileSync('/usr/bin/security', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  if (process.platform === 'darwin') {
    security('create-keychain', '-p', 'fixture', keychain);
    security('unlock-keychain', '-p', 'fixture', keychain);
  }
  const env = { ...process.env, ...(process.platform === 'darwin' ? { INTEGRA_KEYCHAIN: keychain } : {}) };
  const child = spawn(process.env.INTEGRA_APP || require('electron'), [...(process.env.INTEGRA_APP ? [] : ['.']), '--assistant-demo', '--vault', vault,
    '--open', 'note.md', ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret', '--disable-gpu'] : ['--use-mock-keychain']),
    ...(process.platform === 'linux' && process.env.INTEGRA_SMOKE_WAYLAND ? ['--ozone-platform=wayland'] : []),
    '--user-data-dir=' + path.join(scratch, 'profile'), '--remote-debugging-port=' + port], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  let socket;
  try {
    let target;
    for (let n = 0; n < waitSteps && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch { /* launch */ }
    }
    assert.ok(target, 'Electron renderer available');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = event => { const message = JSON.parse(event.data); if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); } };
    const evaluate = async expression => {
      const id = ++seq; const result = new Promise(resolve => pending.set(id, resolve));
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const response = await result;
      if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails));
      return response.result?.result?.value;
    };
    const waitFor = async expression => {
      for (let n = 0; n < waitSteps; n++) { if (await evaluate(expression)) return; await delay(100); }
      throw new Error('Timed out: ' + expression + '\nThe assistant panel showed:\n' + await evaluate("document.querySelector('#chat')?.innerText") + '\nAn open dialog showed:\n' + await evaluate("document.querySelector('dialog[open]')?.innerText") + '\nApplication output:\n' + output);
    };
    await waitFor("document.querySelector('.cm-editor') && document.querySelector('#crumb').textContent === 'note.md'");
    assert.equal(await evaluate("document.querySelector('#share-button').textContent.trim()"), 'Social');
    await evaluate("document.querySelector('#share-button').click()");
    await waitFor("document.querySelector('.share-panel.is-menu:not([hidden])')");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.social-action')].map(b=>b.dataset.action)"), ['share', 'join']);
    await evaluate("document.querySelector('.social-action[data-action=share]').click()");
    await waitFor("document.querySelector('.share-panel .share-primary')");
    await evaluate("document.querySelector('.social-back').click(); document.querySelector('.social-action[data-action=join]').click()");
    await waitFor("document.querySelector('.join-vault[open]')");
    await evaluate("(() => { const i=document.querySelector('.join-vault textarea'); i.value='invalid invite'; i.dispatchEvent(new Event('input')); })()");
    await waitFor("document.querySelector('.join-vault-preview.is-error')");
    assert.equal(await evaluate("document.querySelector('.join-vault button[type=submit]').disabled"), true);
    await evaluate("document.querySelector('.join-vault .settings-close').click()");
    await waitFor("!document.querySelector('.join-vault[open]')");
    assert.equal(await evaluate("document.querySelector('#crumb').textContent"), 'note.md');
    console.log('Packaged Social menu, Share, Join and invalid-invite validation passed.');
    assert.equal(await evaluate("document.querySelectorAll('[aria-label=Settings]').length"), 1);
    await evaluate("document.querySelector('#settings').click()");
    await waitFor("document.querySelector('dialog[open]')");
    // Settings opens on its menu; the keys are on the AI page.
    await evaluate("document.querySelector('.settings-menu [data-section=ai]').click()");
    // Keys: pasted into a private GUI file, never shown again, removable.
    const secret = 'sk-smoke-' + require('node:crypto').randomBytes(12).toString('hex');
    await waitFor("document.querySelector('.key-row small')?.textContent === 'Not set'");
    await evaluate(`(() => { const i=document.querySelector('.key-row input'); i.value=${JSON.stringify(secret)}; document.querySelector('.assistant-settings button[type=submit]').click(); })()`);
    await waitFor("document.querySelector('.key-row small')?.textContent === 'Saved'");
    const credentialFile = path.join(scratch, 'profile', 'credentials.json');
    const saved = JSON.parse(await fs.readFile(credentialFile, 'utf8'));
    assert.equal(saved.OPENCODE_GO_API_KEY.value, undefined);
    assert.equal(typeof saved.OPENCODE_GO_API_KEY.encrypted, 'string');
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal(saved.OPENCODE_GO_API_KEY.host, 'opencode.ai');
    if (process.platform === 'win32') assert.ok(await require('../src/main/privateAcl').isPrivate(credentialFile, await fs.stat(credentialFile)), 'owner-only ACL');
    else assert.equal((await fs.stat(credentialFile)).mode & 0o777, 0o600);
    assert.equal(await evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(secret)}) || Array.from(document.querySelectorAll('input')).some(i => i.value.includes(${JSON.stringify(secret)}))`), false);
    await evaluate("Array.from(document.querySelectorAll('.key-row button')).find(b => !b.hidden).click()");
    await waitFor("document.querySelector('.key-row small')?.textContent === 'Not set'");
    assert.equal(JSON.parse(await fs.readFile(credentialFile, 'utf8')).OPENCODE_GO_API_KEY, undefined);
    await evaluate("document.querySelector('dialog').close()");
    const send = message => evaluate(`(() => { const p=document.querySelector('#prompt');p.value=${JSON.stringify(message)};p.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`);
    // Streaming: a draft is shown while the answer is written, then becomes the checked answer;
    // at no point does a raw evidence id reach the screen. The send button is Stop meanwhile.
    await evaluate(`(() => { window.__seen = { draft: false, rawId: false, stop: false };
      new MutationObserver(() => { if (document.querySelector('[data-draft]')) window.__seen.draft = true;
        if (document.querySelector('#send[data-state=stop]:not(:disabled)')) window.__seen.stop = true;
        if (/\\[e[0-9a-f]{6,}/.test(document.querySelector('#chat')?.textContent || '')) window.__seen.rawId = true; })
        .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true }); })()`);
    await send('Alpha');
    await waitFor("document.querySelector('[data-from=assistant] .sources button')?.textContent.startsWith('1  note.md') && !document.querySelector('[data-draft]')");
    assert.deepEqual(await evaluate('window.__seen'), { draft: true, rawId: false, stop: true });
    await waitFor("document.querySelector('#send').dataset.state === 'send' && document.querySelector('#send').disabled");
    assert.equal(await evaluate("document.querySelector('[data-from=assistant] .cite')?.textContent"), '1');
    if (process.platform === 'linux' && process.env.INTEGRA_APP) {
      const processes = new Map();
      for (const pid of (await fs.readdir('/proc')).filter(value => /^\d+$/.test(value))) {
        try {
          const status = await fs.readFile(`/proc/${pid}/status`, 'utf8');
          processes.set(Number(pid), { parent: Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]),
            command: await fs.readFile(`/proc/${pid}/cmdline`, 'utf8') });
        } catch { /* exited during snapshot */ }
      }
      const descendants = [...processes].filter(([pid]) => {
        const seen = new Set();
        while (pid && !seen.has(pid)) {
          if (pid === child.pid) return true;
          seen.add(pid); pid = processes.get(pid)?.parent;
        }
        return false;
      }).map(([, info]) => info.command);
      assert.ok(descendants.some(command => {
        const binary = command.split('\0')[0];
        return binary.endsWith('/resources/engine/integra-engine') ||
          (binary === process.env.INTEGRA_ENGINE && path.basename(binary) === 'integra-engine');
      }),
        'assistant uses the bundled frozen engine');
      assert.ok(!descendants.some(command => /\/python(?:3(?:\.\d+)?)?$/.test(command.split('\0')[0])),
        'assistant needs no system Python');
    }
    // The verifier works in the background: no judgment rows or answer warnings in the chat.
    assert.equal(await evaluate("document.querySelectorAll('#chat details:not(.thinking), #chat .proposal-warning').length"), 0);
    // The model's reasoning (the demo sends some) is one quiet line, closed, timed once it stopped.
    assert.match(await evaluate("document.querySelector('#chat .thinking summary')?.textContent || ''"), /^Thought for \d+s$/);
    assert.equal(await evaluate("document.querySelector('#chat .thinking').open"), false);
    // Replies are plain text by default; Bubbles (Settings → Appearance) frames them again.
    const frame = "getComputedStyle(document.querySelector('[data-from=assistant]')).borderTopWidth";
    assert.equal(await evaluate(frame), '0px');
    await evaluate("document.documentElement.dataset.replies = 'bubbles'");
    await waitFor(`${frame} === '1px'`);         // waited for: a style transition may still be running
    await evaluate("delete document.documentElement.dataset.replies");
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'w',ctrlKey:true,bubbles:true}))");
    await waitFor("!document.querySelector('#empty-state').hidden");
    await evaluate("document.querySelector('[data-from=assistant] .sources button').click()");
    await waitFor("document.querySelector('#empty-state').hidden && document.querySelector('#crumb').textContent === 'note.md' && !document.querySelector('#toolbar-host').firstElementChild.hidden");
    await send('Alpha => Beta');
    await waitFor("Array.from(document.querySelectorAll('button')).some(x=>x.textContent==='Accept change')");
    // Held until the turn finishes (a later edit in the same turn may replace it), then decidable.
    await waitFor("Array.from(document.querySelectorAll('button')).some(x=>x.textContent==='Accept change' && !x.disabled)");
    assert.equal(await fs.readFile(path.join(vault, 'note.md'), 'utf8'), 'Alpha is the project name.\n');
    await evaluate("Array.from(document.querySelectorAll('button')).find(x=>x.textContent==='Accept change').click()");
    await waitFor("Array.from(document.querySelectorAll('button')).some(x=>x.textContent==='Undo accepted change')");
    assert.equal(await fs.readFile(path.join(vault, 'note.md'), 'utf8'), 'Beta is the project name.\n');
    await evaluate("Array.from(document.querySelectorAll('button')).find(x=>x.textContent==='Undo accepted change').click()");
    await waitFor("document.querySelector('.cm-content')?.textContent.includes('Alpha')");
    assert.equal(await fs.readFile(path.join(vault, 'note.md'), 'utf8'), 'Alpha is the project name.\n');
    if (process.platform === 'linux') {
      // The offline judge deliberately escalates every shell result. Its second synthetic
      // provider returns the real tool output; keep that fixture behavior out of live policy.
      await evaluate("(async()=>{const {settings}=await integra.assistant.settings(); await integra.assistant.settings({settings:{...settings,escalation_model:'synthetic-demo'}});})()");
      await evaluate("integra.assistant.mode(true,'sandbox')");
      await evaluate('window.__shellEvents=[]; integra.assistant.onEvent(e=>window.__shellEvents.push(e)); true');
      const shell = async command => {
        await evaluate('window.__shellEvents=[]; true');
        await evaluate(`integra.assistant.turn(${JSON.stringify('demo shell ')}+${JSON.stringify(command)},null)`);
        await waitFor("window.__shellEvents.some(e=>e.type==='done')");
        const events = await evaluate('window.__shellEvents');
        assert.equal(events.find(e=>e.type==='done').status, 'completed', JSON.stringify(events));
        const answer = events.find(e=>e.type==='answer').text;
        assert.ok(answer.startsWith('Synthetic tool completed: '), answer);
        return JSON.parse(answer.slice('Synthetic tool completed: '.length));
      };
      const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
      const external = path.join(scratch, 'external.txt'), privateFile = path.join(scratch, 'profile', 'protected.txt');
      await fs.writeFile(external, 'UNCHANGED'); await fs.writeFile(privateFile, 'PRIVATE_PROFILE');
      await fs.writeFile(path.join(vault, '.env'), 'PRIVATE_VAULT');
      const ordinary = await shell('cat /etc/os-release >/dev/null && head -1 "$INTEGRA_VAULT/note.md" && printf scratch > allowed && printf PRIVATE_SCRATCH > .env && printf READ_OK');
      assert.equal(ordinary.exit_code, 0); assert.match(ordinary.text, /READ_OK/);
      const masks = await shell('cat ' + quote(privateFile) + ' "$INTEGRA_VAULT/.env" .env 2>/dev/null; printf MASK_OK');
      assert.equal(masks.exit_code, 0); assert.equal(masks.text, 'MASK_OK');
      const write = await shell('printf bad > ' + quote(external));
      assert.notEqual(write.exit_code, 0); assert.equal(await fs.readFile(external, 'utf8'), 'UNCHANGED');
      const network = await shell("bash -c 'exec 3<>/dev/tcp/127.0.0.1/9'");
      assert.notEqual(network.exit_code, 0); assert.match(network.text, /Operation not permitted/);
      const socketPath = path.join(scratch, 'host.sock'); let connections = 0;
      const service = net.createServer(connection => { connections++; connection.destroy(); });
      await new Promise(resolve => service.listen(socketPath, resolve));
      try {
        const socket = await shell('curl --silent --show-error --max-time 2 --unix-socket ' + quote(socketPath) + ' http://localhost');
        assert.notEqual(socket.exit_code, 0); assert.notEqual(socket.exit_code, 127, 'curl installed for host-socket test');
        assert.equal(connections, 0);
      } finally { await new Promise(resolve => service.close(resolve)); }
      console.log('Packaged engine Bubblewrap passed: broad reads, scratch writes, credential masks, external-write, network and host-socket denial.');
    }
    await evaluate('setTimeout(() => window.close(), 10); true');
    await delay(600);
    assert.doesNotMatch(output, /Object has been destroyed|Uncaught Exception|UnhandledPromiseRejection/);
    assert.ok(!output.includes('sk-smoke-'), 'a key reached the app or engine logs');
    console.log('Assistant smoke passed: single settings entry, private GUI keys saved and removed, streamed draft revealed as plain text, thinking, Send turning to Stop and back, numbered citations, cited answer/source navigation, reviewed edit, acceptance, undo, graceful close.');
  } finally {
    socket?.close();
    if (process.platform === 'win32') { try { require('node:child_process').execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already stopped */ } }
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ } }
    await delay(300);
    if (process.platform === 'darwin') try { security('delete-keychain', keychain); } catch { /* fixture already removed */ }
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
