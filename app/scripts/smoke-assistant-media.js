#!/usr/bin/env node
'use strict';
// Real Electron protocol, decoder and layouts; disposable profile, no paid model calls.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { createAssistantMedia } = require('../src/main/assistantMedia');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-smoke-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.writeFile(path.join(vault, 'note.md'), '# Media fixture\n');
  const cache = createAssistantMedia(profile);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="#4278c0"/></svg>');
  const media = await cache.hostCalls['media.store']({ mime: 'image/svg+xml', data: svg.toString('base64') });
  await fs.writeFile(path.join(vault, 'local.svg'), svg);
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  const keychain = path.join(scratch, 'fixture.keychain-db');
  const security = (...args) => execFileSync('/usr/bin/security', args, { stdio: 'pipe' });
  if (process.platform === 'darwin') { security('create-keychain', '-p', 'fixture', keychain); security('unlock-keychain', '-p', 'fixture', keychain); }
  const child = spawn(process.env.INTEGRA_APP || require('electron'), [...(process.env.INTEGRA_APP ? [] : ['.']),
    '--assistant-demo', '--vault', vault, '--open', 'note.md', '--use-mock-keychain',
    '--user-data-dir=' + profile, '--remote-debugging-port=' + port], {
    cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INTEGRA_KEYCHAIN: keychain },
  });
  let output = '', socket;
  child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
  try {
    let target;
    for (let i = 0; i < 150 && !target; i++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && t.url.includes('index.html')); } catch { /* launching */ }
    }
    assert.ok(target, output);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const js = async expression => {
      const id = ++seq, reply = new Promise(resolve => pending.set(id, resolve));
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const m = await reply;
      if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails));
      return m.result?.result?.value;
    };
    const until = async expression => {
      for (let i = 0; i < 150; i++) { if (await js(expression)) return; await delay(100); }
      throw new Error('Timed out: ' + expression + '\n' + output);
    };
    await until("document.querySelector('.cm-editor') && document.querySelector('#crumb').textContent === 'note.md'");
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"Assistant permissions\"]').options].map(o => o.textContent)"), ['Review changes', 'Full access']);
    await js(`(async () => {
      const { renderMarkdown } = await import('./js/chatMarkdown.js');
      const { renderUI } = await import('./js/assistantUI.js');
      const chat = document.querySelector('#chat'); chat.replaceChildren();
      const msg = document.createElement('div'); msg.className = 'msg'; msg.dataset.from = 'assistant'; msg.id = 'media-test';
      renderMarkdown(msg, ${JSON.stringify(`![Cached image](${media.url})\n\n![Vault image](local.svg)\n\n![Audio](integra-media://vault/clip.mp3)\n\n![Video](integra-media://vault/clip.mp4)`)});
      chat.append(msg); msg.scrollIntoView();
      msg.append(renderUI(${JSON.stringify(`root = Media("${media.url}", "OpenUI image")`)}));
      document.querySelector('#panel-right').dataset.open = 'true';
      return true;
    })()`);
    await until("[...document.querySelectorAll('#media-test img')].every(i => i.complete && i.naturalWidth === 800)");
    const fit = "[...document.querySelectorAll('#media-test img')].every(i => !i.hidden && i.getBoundingClientRect().width > 0 && i.getBoundingClientRect().width <= document.querySelector('#media-test').getBoundingClientRect().width + 1)";
    assert.equal(await js(fit), true, 'images fit the side panel');
    assert.deepEqual(await js("[...document.querySelectorAll('#media-test audio, #media-test video')].map(e => [e.tagName,e.controls,e.autoplay,e.preload])"), [['AUDIO', true, false, 'none'], ['VIDEO', true, false, 'none']]);
    await js("document.querySelector('#assistant-expand').click(); true");
    await until("document.querySelector('.body-row').classList.contains('is-assistant-wide') && !document.querySelector('.is-swapping')");
    assert.equal(await js(fit), true, 'images fit the expanded assistant');
    assert.equal(await js("document.querySelectorAll('#media-test img').length"), 3);
    console.log('PASS: cached and vault images decoded; Markdown and OpenUI media render in panel and expanded layouts; audio/video have controls and never autoplay.');
  } finally {
    socket?.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
    await delay(300);
    if (process.platform === 'darwin') try { security('delete-keychain', keychain); } catch { /* removed */ }
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
