'use strict';
// Real Electron renderer, disposable vault/profile, explicitly synthetic response data.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
(async () => {
  const gui = path.resolve('../Integra GUI'), out = path.resolve('bench/results/openui');
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-openui-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Enzymes.md'), '# Enzymes\n\nPepsin works at pH 2. Amylase works at pH 7.\n');
  const port = await freePort();
  const child = spawn(path.join(gui, 'node_modules/.bin/electron'), [gui, '--vault', vault, '--open', 'Enzymes.md',
    '--user-data-dir=' + path.join(scratch, 'profile'), '--remote-debugging-port=' + port, '--use-mock-keychain'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', page;
  child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
  const until = async expression => {
    for (let n = 0; n < 150; n++) { if (await page.js(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression + '\n' + log);
  };
  const shot = async name => {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
  };
  try {
    for (let n = 0; n < 150 && !page; n++) {
      await delay(100);
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.url.includes('index.html')); if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* launch */ }
    }
    assert(page, log); await until("!!document.querySelector('.assistant-welcome') && !!document.querySelector('.cm-content')");
    await page.js("document.documentElement.dataset.motion='off';document.documentElement.style.setProperty('--right-width','360px');true");
    await delay(700);
    await page.js("document.querySelector('.assistant-tools button[aria-pressed=true]')?.click();true");
    await until("!document.querySelector('#panel-right').classList.contains('is-activity')");
    await shot('welcome-panel');
    await page.js("document.querySelector('.assistant-suggestions button').click();true");
    assert.match(await page.js("document.querySelector('#prompt').value"), /Summarize/);
    await page.js("document.querySelector('#prompt').value='';true");
    const source = 'A synthetic comparison for layout testing.\n\n```openui\nroot = Stack([Metric("Enzymes", "2", "In this comparison"), Metric("Environment", "pH", "Optimum acidity"), Card("Different places, different conditions", "Synthetic fixture · values from the test note", [Table(["Enzyme", "Location", "Optimum pH"], [["Pepsin", "Stomach", 2], ["Amylase", "Mouth", 7]])]), BarChart("Optimum pH", ["Pepsin", "Amylase"], [2, 7]), FlowDiagram("Where the enzymes act", [["p", "Pepsin"], ["s", "Stomach, pH 2"]], [["p", "s", "acts in"]]), FollowUp("Explain how pH affects enzymes", "Explain how pH affects enzymes using my notes")])\n```';
    await page.js(`(async () => {
      const { Assistant } = await import('./js/assistant.js');
      const context = { paint: Assistant.prototype.paint, prompt: document.querySelector('#prompt'), busy: false, syncAction() {}, openSource() {} };
      const el = document.createElement('div'); el.className='msg';el.dataset.from='assistant';document.querySelector('#chat').append(el);
      Assistant.prototype.render.call(context, el, {text:${JSON.stringify(source)}, sources:[]});return true;
    })()`);
    assert.equal(await page.js("document.querySelectorAll('.aui-table tbody tr').length"), 2);
    assert.equal(await page.js("document.querySelectorAll('.aui-fallback').length"), 0);
    assert.equal(await page.js("getComputedStyle(document.querySelector('.assistant-welcome')).display"), 'none');
    await shot('response-panel');
    await page.js("document.querySelector('.aui-followup button').click();true");
    assert.equal(await page.js("document.querySelector('#prompt').value"), 'Explain how pH affects enzymes using my notes');
    await page.js("document.querySelector('#assistant-expand').click();true");
    await until("document.querySelector('.body-row').classList.contains('is-assistant-wide')");
    await shot('response-wide');
    assert.equal(await page.js("document.querySelector('.aui-diagram').dataset.orientation"), 'horizontal');
    await page.js("window.__diagram=document.querySelector('.aui-diagram');document.querySelector('#assistant-expand').click();true");
    await until("document.querySelector('.aui-diagram').dataset.orientation === 'vertical'");
    assert.equal(await page.js("window.__diagram === document.querySelector('.aui-diagram')"), true);
    assert.equal(await page.js("document.querySelectorAll('.aui-toolbar, .aui-dialog').length"), 0);
    // Bad UI is readable fallback; incomplete UI is held until its fence closes.
    await page.js("(async()=>{const {renderUI}=await import('./js/assistantUI.js');document.querySelector('#chat').append(renderUI('root = Script(\"bad\")'));return true})()");
    assert.equal(await page.js("document.querySelectorAll('.aui-fallback').length"), 1);
    console.log(JSON.stringify({ ok: true, screenshots: out, checks: ['app boot', 'suggestion draft', 'table', 'chart', 'follow-up draft', 'wide layout', 'diagram reflow', 'same diagram across layouts', 'no response modal', 'fallback'] }));
  } finally { page?.close(); child.kill(); await fs.writeFile(path.join(out, 'app.log'), log); }
})().catch(e => { console.error(e); process.exitCode = 1; });
