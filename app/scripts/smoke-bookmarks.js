'use strict';
// Exercise the real renderer and host in an isolated app profile through Electron's CDP port.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-board-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Purpose.md'), '# Shared direction\n\nCollect evidence, then write a report.');
  const fixture = http.createServer((_request, response) => { response.end('<!doctype html><title>Local research article</title><p>Evidence</p>'); });
  await new Promise(resolve => fixture.listen(0,'127.0.0.1',resolve)); const fixturePort=fixture.address().port;
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(path.join(root, 'node_modules/.bin/electron'), ['.', '--use-mock-keychain', '--vault', vault,
    `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let socket, sequence = 0; const requests = new Map(), errors = [];
  child.stderr.on("data", bytes => { if (/\[renderer:error\]/.test(bytes.toString())) { errors.push(bytes.toString()); if (process.env.SHOW_ERRORS) console.log(bytes.toString().slice(0, 600)); } });
  child.stdout.resume();
  const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression: `(async()=>{return (${expression})})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression.slice(0, 160)} :: ${result.exceptionDetails.exception?.description?.split('\n')[0] || JSON.stringify(result.exceptionDetails).slice(0, 200)}`); return result.result?.value;
  };
  const run = expression => evaluate(`(async()=>{${expression}})()`);
  const until = async expression => { const start = Date.now(); while (Date.now() - start < 15000) { if (await evaluate(expression)) return; await pause(60); } if (process.env.SHOW_ERRORS) console.log('STATE', await evaluate(`JSON.stringify({cards:document.querySelectorAll('.pb-card').length, po:!!document.querySelector('.po'), cm:!!document.querySelector('.po .cm-editor'), poText:document.querySelector('.po')?.textContent.slice(0,80), page:document.querySelector('.gv-board')?.hidden, toast:document.querySelector('.gv-toast')?.textContent})`)); throw new Error(`Timed out: ${expression}`); };
  try {
    let target;
    for (let i = 0; i < 150; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && p.url.endsWith('index.html')); } catch { /* starting */ }
      if (target) break; await pause(100);
    }
    assert.ok(target, 'app page became available'); socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const m = JSON.parse(event.data), pending = requests.get(m.id); if (pending) { requests.delete(m.id); m.error ? pending.reject(new Error(m.error.message)) : pending.resolve(m.result); } });
    await until('!!window.integra && !!document.querySelector(".cm-editor")');
    if (process.env.SHOW_ERRORS) { socket.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(m.params.exceptionDetails).slice(0, 700)); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') console.log('CERR', JSON.stringify(m.params.args).slice(0, 500)); }); await command('Runtime.enable'); }
    const bookmarks = `await import('./js/bookmarks.js')`;
    await until(`!!document.querySelector('.pin-head .bookmark-add-folder')`);
    assert.equal(await evaluate(`document.getElementById('pin-note')`), null);
    assert.equal(await evaluate(`document.querySelectorAll('.tree-views').length`), 0);
    // Normal notes use the single seal at the bottom.
    await until(`!!document.querySelector('.row[data-path="Purpose.md"]')`);
    await run(`document.querySelector('.row[data-path="Purpose.md"]').click()`);
    await until(`document.getElementById('general-pin').disabled===false`);
    await run(`document.getElementById('general-pin').click()`);
    await until(`document.getElementById('general-pin').getAttribute('aria-pressed')==='true'`);
    await until(`!!document.querySelector('.row[data-pinned][data-path="Purpose.md"]')`);
    // Optional folder names; folder creation and rename use the real tree input.
    await run(`document.querySelector('.bookmark-add-folder').click()`);
    await until(`!!document.querySelector('.tree-rename')`);
    await run(`(() => {const i=document.querySelector('.tree-rename');i.value='Research';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`);
    await until(`document.querySelector('.row[data-group] .name')?.textContent==='Research'`);
    await run(`window.folderId=document.querySelector('.row[data-group]').dataset.group; await (${bookmarks}).editBookmark({op:'move',path:'Purpose.md',into:window.folderId})`);
    // A plan's own header controls its bookmark and the bookmark returns to that plan.
    await run(`window.planFixture=await window.integra.goals.save({title:'Bookmark research',points:false,children:[]}); await (await import('./js/centreViews.js')).centreViews.open('goals')`);
    await until(`!!document.querySelector('.gh-card')`);
    await run(`document.querySelector('.gh-card').click()`);
    await until(`document.querySelector('.goals .gv-head .bookmark-seal')?.checkVisibility() && !document.querySelector('.goals .gv-head .bookmark-seal').disabled`);
    await run(`document.querySelector('.goals .gv-head .bookmark-seal').click()`);
    await until(`document.querySelectorAll('.row[data-pinned][data-kind="bookmark"]').length===2`);
    // Curriculum has the same optional bookmark control.
    await run(`await (await import('./js/centreViews.js')).centreViews.open('curriculum')`);
    await until(`[...document.querySelectorAll('.curriculum .gh-new')].some(b => b.textContent==='Try the sample course')`);
    await run(`[...document.querySelectorAll('.curriculum .gh-new')].find(b => b.textContent==='Try the sample course').click()`);
    await until(`document.querySelector('.curriculum .ch-title')?.textContent.includes('Ratios')`);
    await run(`document.querySelector('.curriculum .gv-head .bookmark-seal').click()`);
    await until(`document.querySelector('.curriculum .gv-head .bookmark-seal').getAttribute('aria-pressed')==='true'`);
    // Atlases stay in Atlas until explicitly bookmarked.
    await run(`window.atlasFixture=await window.integra.atlas.create({title:'Field sites',folder:'Maps'}); await (await import('./js/centreViews.js')).centreViews.open('atlas')`);
    await until(`[...document.querySelectorAll('.atlas-view .bookmark-seal')].some(b => b.checkVisibility() && !b.disabled)`);
    assert.equal(await evaluate(`document.querySelectorAll('.row[data-path$=".atlas"]').length`),0);
    assert.equal(await evaluate(`document.querySelectorAll('.row[data-path="Maps"]').length`),0);
    await run(`[...document.querySelectorAll('.atlas-view .bookmark-seal')].find(b => b.checkVisibility() && !b.disabled).click()`);
    await until(`!!document.querySelector('.row[data-path$=".atlas"][data-pinned]')`);
    assert.equal(await evaluate(`document.querySelectorAll('.row[data-path$=".atlas"]').length`),1);
    // News bookmarks remember the exact set, not just the News view.
    await run(`window.newsFixture=await window.integra.news.createSet({title:'Morning papers'}); await (await import('./js/bookmarks.js')).openBookmark('integra://bookmark/news/'+encodeURIComponent(window.newsFixture.path), {})`);
    await until(`document.querySelector('.news-crumb-text').textContent==='Morning papers'`);
    await run(`document.querySelector('.news-bar .bookmark-seal').click()`);
    await until(`document.querySelector('.news-bar .bookmark-seal').getAttribute('aria-pressed')==='true'`);
    // Quick note bookmarks open and focus that particular note.
    await run(`window.qnFixture=await window.integra.quickNotes.save(null,'# Questions to investigate'); document.getElementById('view-notes').click()`);
    await until(`!!document.querySelector('.qn-foot .bookmark-seal')`);
    await run(`document.querySelector('.qn-foot .bookmark-seal').click()`);
    await until(`document.querySelector('.qn-foot .bookmark-seal').getAttribute('aria-pressed')==='true'`);
    await run(`document.querySelector('.row[data-pinned][data-path^="integra://bookmark/quicknote/"]').click()`);
    await until(`document.activeElement?.classList.contains('qn-card')`);
    // Browser bookmark stores a real URL/title and reopens the page in the browser.
    await run(`await (await import('./js/centreViews.js')).centreViews.open('browser'); await window.integra.browser.go('http://127.0.0.1:'+${fixturePort}+'/article')`);
    await until(`document.querySelector('.web-toolbar .bookmark-seal')?.disabled===false`);
    await run(`document.querySelector('.web-toolbar .bookmark-seal').click()`);
    await until(`!!document.querySelector('.row[data-pinned][data-path^="http://127.0.0.1:"]')`);
    assert.equal(await evaluate(`document.querySelector('.row[data-path^="http://127.0.0.1:"] .name').textContent`),'Local research article');
    await run(`(await import('./js/centreViews.js')).centreViews.close('browser'); document.querySelector('.row[data-path^="http://127.0.0.1:"]').click()`);
    await until(`document.querySelector('.web-browser').checkVisibility()`);
    await run(`document.querySelector('.row[data-path^="integra://bookmark/board/"]').click()`);
    await until(`document.querySelector('.gv-title').value==='Bookmark research' && document.querySelector('.goals').checkVisibility() && document.querySelector('.web-browser').hidden`);
    const before=await evaluate(`JSON.stringify((await window.integra.pins.bookmarks()).own)`);
    await command('Page.reload'); await until(`!!document.querySelector('.pin-head') && document.querySelectorAll('.row[data-pinned][data-kind="bookmark"]').length===7`);
    assert.equal(await evaluate(`JSON.stringify((await window.integra.pins.bookmarks()).own)`), before);
    await run(`document.querySelector('.row[data-path="Purpose.md"]:not([data-pinned])').click()`);
    await until(`document.querySelector('#editor-host .cm-editor')?.checkVisibility() && document.getElementById('general-pin').checkVisibility()`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.row[data-path^="http://127.0.0.1:"] .name')).fontStyle`),'normal');
    const shot = path.join(root,'node_modules/.cache/bookmarks-smoke.png'); await fs.mkdir(path.dirname(shot),{recursive:true});
    const image = await command('Page.captureScreenshot',{format:'png'}); await fs.writeFile(shot,Buffer.from(image.data,'base64'));
    assert.deepEqual(errors, []); console.log('Bookmark smoke passed: note, plan, curriculum, atlas, news, quick note, browser, folder naming, exact navigation and reload persistence. Screenshot: '+shot);
  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    fixture.close(); await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
