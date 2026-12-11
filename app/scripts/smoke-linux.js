#!/usr/bin/env node
'use strict';
// Launch an installed executable or AppImage from /tmp, using only disposable files.
// Run inside an unlocked disposable Secret Service session; never disable the sandbox.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { zipSync, strToU8 } = require('fflate');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitMs = Number(process.env.INTEGRA_SMOKE_WAIT_MS || 30000);

(async () => {
  assert.equal(process.platform, 'linux');
  assert.ok(process.env.INTEGRA_APP, 'Set INTEGRA_APP to the packaged executable or AppImage');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-linux-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'note.md'), '# Alpha\n\nA Linux fixture.\n');
  const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.env.INTEGRA_APP, ['--vault', vault, '--open', 'note.md',
    '--password-store=gnome-libsecret', '--disable-gpu', ...(process.env.INTEGRA_SMOKE_WAYLAND ? ['--ozone-platform=wayland'] : []), '--user-data-dir=' + path.join(scratch, 'profile'),
    '--remote-debugging-port=' + port], { cwd: '/tmp', detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', socket;
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  try {
    let target; const deadline = Date.now() + waitMs;
    while (!target && Date.now() < deadline) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.endsWith('/index.html')); } catch { /* booting */ }
      if (!target) await delay(100);
    }
    assert.ok(target, 'packaged renderer loaded: ' + output);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let next = 0; const pending = new Map();
    socket.onmessage = event => {
      const value = JSON.parse(event.data), item = pending.get(value.id);
      if (item) { pending.delete(value.id); clearTimeout(item.timer); item.resolve(value); }
    };
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, waitMs);
      pending.set(id, { resolve, timer }); socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (value.result?.exceptionDetails) throw new Error(JSON.stringify(value.result.exceptionDetails));
      return value.result?.result?.value;
    };
    const until = async expression => {
      const end = Date.now() + (expression === 'window.__downloadResult' ? 900000 : waitMs);
      while (Date.now() < end) { if (await evaluate(expression)) return; await delay(100); }
      const detail = await evaluate("JSON.stringify({crumb:document.querySelector('#crumb')?.textContent,visibility:document.visibilityState,trace:window.__pdfTrace,notice:document.querySelector('.pdf-notice')?.textContent,text:[...document.querySelectorAll('.pdf-reader .textLayer')].map(n=>n.textContent),canvas:[...document.querySelectorAll('.pdf-reader canvas')].map(n=>({width:n.width,height:n.height})),reader:document.querySelector('.pdf-reader')?.getBoundingClientRect().toJSON()})");
      if (process.env.INTEGRA_SMOKE_SHOT) {
        try {
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          await fs.writeFile(process.env.INTEGRA_SMOKE_SHOT, Buffer.from(shot.result.data, 'base64'));
        } catch { /* retain the original failure even when the compositor has no frame */ }
      }
      throw new Error('Timed out: ' + expression + '\n' + detail + '\n' + output);
    };
    await until("document.querySelector('#crumb')?.textContent === 'note.md' && document.querySelector('.cm-editor')");
    assert.deepEqual(await evaluate("({platform:integra.platform,require:typeof require,process:typeof process})"),
      { platform: 'linux', require: 'undefined', process: 'undefined' });
    const processes = new Map();
    for (const pid of (await fs.readdir('/proc')).filter(p => /^\d+$/.test(p))) {
      try {
        const status = await fs.readFile('/proc/' + pid + '/status', 'utf8');
        const command = await fs.readFile('/proc/' + pid + '/cmdline', 'utf8');
        processes.set(Number(pid), { parent: Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]), status, command });
      } catch { /* a process exited during the snapshot */ }
    }
    const renderers = [...processes].filter(([pid, info]) => {
      if (!info.command.includes('--type=renderer')) return false;
      // Zypak's portal starts the renderer outside the flatpak CLI's process ancestry.
      if (process.env.INTEGRA_SMOKE_FLATPAK && info.command.includes('--user-data-dir=' + path.join(scratch, 'profile'))) return true;
      const visited = new Set();
      while (pid && !visited.has(pid)) {
        if (pid === child.pid) return true;
        visited.add(pid); pid = processes.get(pid)?.parent;
      }
      return false;
    });
    assert.ok(renderers.length, 'packaged renderer process');
    for (const [, renderer] of renderers) {
      assert.match(renderer.status, /^Seccomp:\s+2$/m, 'Chromium syscall sandbox');
      assert.match(renderer.status, /^NoNewPrivs:\s+1$/m, 'Chromium privilege sandbox');
      assert.ok(!renderer.command.includes('--no-sandbox'));
    }
    assert.equal(await evaluate("getComputedStyle(document.body).getPropertyValue('--titlebar-inset').trim()"), '0px');
    const before = await evaluate("integra.vault.search('Alpha', 8)");
    assert.ok(before.some(hit => hit.path === 'note.md'), 'packaged ripgrep search');
    await evaluate("document.querySelector('.cm-content').focus()");
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', modifiers: 2, windowsVirtualKeyCode: 35 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', modifiers: 2, windowsVirtualKeyCode: 35 });
    await send('Input.insertText', { text: '\nSaved from Linux smoke.\n' });
    // A read overlapping the autosave write is refused by design; poll again rather than fail.
    await until("(async()=> { try { return (await integra.vault.read('note.md')).content.includes('Saved from Linux smoke.'); } catch { return false; } })()");
    assert.match(await fs.readFile(path.join(vault, 'note.md'), 'utf8'), /Saved from Linux smoke/);
    // Current note controls and PDF settings must also work in the installed Linux app.
    assert.ok(await evaluate("document.querySelector('.toolbar .tb-title') && document.querySelector('.toolbar .tb-more')"));
    await evaluate("document.querySelector('.tb-title').click()");
    await until("document.querySelector('.ex-menu')?.textContent.includes('Note text')");
    await evaluate("[...document.querySelectorAll('.ex-menu-item')].find(b => b.textContent.trim() === 'Centre').click()");
    assert.equal(await evaluate('document.documentElement.dataset.textAlign'), 'center');
    await evaluate("[...document.querySelectorAll('.ex-menu-item')].find(b => b.textContent.trim() === 'Left').click()");
    await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
    await evaluate("document.querySelector('.tb-read').click()");
    await until("document.querySelector('.toolbar').classList.contains('is-reading')");
    await evaluate("document.querySelector('.tb-read').click()");
    await until("!document.querySelector('.toolbar').classList.contains('is-reading')");
    await evaluate("document.querySelector('.tb-more').click()");
    await until("document.querySelector('.ex-menu')?.textContent.includes('Export to PDF')");
    await evaluate("[...document.querySelectorAll('.ex-menu-item')].find(b => b.textContent.includes('Export to PDF')).click()");
    await until("document.querySelector('.pdf-dialog canvas')?.width > 0 && !document.querySelector('.pdf-dialog').classList.contains('is-busy')");
    assert.ok(await evaluate("document.querySelector('.pdf-dialog [name=font]') && document.querySelector('.pdf-dialog [name=fontSize]') && document.querySelector('.pdf-dialog [name=lineHeight]')"));
    await evaluate("(() => { const m=document.querySelector('.pdf-dialog [name=margins]'); m.value='custom'; m.dispatchEvent(new Event('change')); })()");
    await until("document.querySelector('.pdf-dialog [name=margin-top]') && !document.querySelector('.pdf-dialog').classList.contains('is-busy')");
    await evaluate("document.querySelector('.pdf-close').click()");
    await until("!document.querySelector('.pdf-dialog')");
    const pdf = await evaluate("(async()=>{const p=await integra.pdf.preview('note.md',{});return {size:p.length,header:Array.from(p.slice(0,5)),bytes:Array.from(p)};})()");
    assert.ok(pdf.size > 1000); assert.deepEqual(pdf.header, [37, 80, 68, 70, 45]);
    await evaluate('integra.pdf.close()');
    if (process.env.INTEGRA_SMOKE_PDF_TRACE) await evaluate(`(() => {
      window.__pdfTrace=[]; const digest=crypto.subtle.digest.bind(crypto.subtle), NativeWorker=Worker;
      crypto.subtle.digest=(...args)=>{window.__pdfTrace.push('digest started'); return digest(...args).then(v=>{window.__pdfTrace.push('digest finished');return v;});};
      window.Worker=class extends NativeWorker { constructor(...args){super(...args);window.__pdfTrace.push('worker created');this.addEventListener('error',e=>window.__pdfTrace.push('worker error '+e.message));this.addEventListener('message',e=>window.__pdfTrace.push('worker message '+e.data?.action));} };
    })()`);
    await fs.writeFile(path.join(vault, 'sample.pdf'), Buffer.from(pdf.bytes));
    await until("document.querySelector('.row[data-path=\"sample.pdf\"]')");
    await evaluate("document.querySelector('.row[data-path=\"sample.pdf\"]').click()");
    await until("document.querySelector('.pdf-reader .page canvas')?.width > 0 && document.querySelector('.pdf-reader .textLayer')?.textContent.includes('Alpha')");
    const plan = await evaluate("integra.goals.save({title:'Linux acceptance',children:[{title:'Read a note',status:'done'}]})");
    assert.ok(plan.id); assert.equal(plan.children[0].status, 'done');
    assert.ok((await evaluate('integra.goals.list()')).some(p => p.id === plan.id));
    assert.equal(await evaluate(`integra.goals.remove(${JSON.stringify(plan.id)})`), true);
    const zip = files => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
    const fixtures = {
      'sample.docx': zip({ '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p></w:body></w:document>' }),
      'sample.odt': zip({ 'content.xml': '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Hello ODT</text:p></office:text></office:body></office:document-content>' }),
      'sample.rtf': strToU8('{\\rtf1\\ansi Hello RTF\\par}'),
      'sample.html': strToU8('<p>Hello HTML</p><script>throw 1</script>'),
    };
    for (const [name, bytes] of Object.entries(fixtures)) {
      const text = await evaluate(`integra.goals.convert(${JSON.stringify(name)},new Uint8Array(${JSON.stringify(Array.from(bytes))}))`);
      assert.match(text, /Hello/, name);
    }
    for (const name of ['old.doc', 'old.rtfd', 'old.webarchive'])
      assert.match(await evaluate(`(async()=>{try{await integra.goals.convert(${JSON.stringify(name)},new Uint8Array([1]));return '';}catch(e){return e.message;}})()`), /not supported/);
    const models = await evaluate('integra.assistant.models.list()');
    assert.equal(models.arch, 'x64'); assert.ok(models.memory > 0 && models.models.length > 0);
    const verifier = await evaluate("integra.assistant.verifier('verifier.status')");
    assert.equal(verifier.local_ready, true, 'bundled verifier');
    if (process.env.INTEGRA_SMOKE_LOCAL_DIR) {
      await evaluate("window.__downloadResult=null; integra.assistant.models.download('qwen3.5-2b').then(value=>window.__downloadResult={value},error=>window.__downloadResult={error:error.message}); true");
      await until('window.__downloadResult');
      const downloaded = await evaluate('window.__downloadResult');
      assert.deepEqual(downloaded, { value: { installed: true } });
      const entry = (await evaluate('integra.assistant.models.list()')).models.find(m => m.id === 'qwen3.5-2b');
      assert.equal(entry.state, 'installed');
      await fs.mkdir(process.env.INTEGRA_SMOKE_LOCAL_DIR, { recursive: true });
      await fs.link(path.join(scratch, 'profile', 'models', entry.file), path.join(process.env.INTEGRA_SMOKE_LOCAL_DIR, entry.file));
      console.log('Packaged GUI downloaded and verified Qwen 3.5 2B; retained the test model for CPU inference.');
    }
    if (process.env.INTEGRA_SMOKE_SHOT) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(process.env.INTEGRA_SMOKE_SHOT, Buffer.from(shot.result.data, 'base64'));
    }
    assert.doesNotMatch(output, /\[renderer:(error|warning)\]|Uncaught Exception|UnhandledPromiseRejection/);
    console.log('Linux package smoke passed: sandboxed renderer, native layout, editor save, search, PDF export and reader, Goals, four office formats, unsupported legacy formats, local model catalog and bundled verifier.');
  } finally {
    socket?.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
    await delay(300); await fs.rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
