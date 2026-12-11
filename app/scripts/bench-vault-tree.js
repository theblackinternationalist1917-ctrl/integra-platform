'use strict';
/* Vault-open to file-tree latency probe. Pass --app <source folder> to compare an archived app's
 * Contents/Resources/app with this checkout, using the same Electron runtime and disposable note. */
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const value = (flag, fallback) => process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback;
const source = value('--app', ROOT);
const out = value('--out', path.join(ROOT, 'docs/vault-tree-latency/fixed.json'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function port() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const p = server.address().port; await new Promise(resolve => server.close(resolve)); return p;
}
async function session(url) {
  const socket = new WebSocket(url), pending = new Map(); let next = 0;
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => {
    const message = JSON.parse(event.data), call = pending.get(message.id); if (!call) return;
    pending.delete(message.id); clearTimeout(call.timer);
    if (message.error) call.reject(new Error(JSON.stringify(message.error))); else call.resolve(message.result);
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  return { close: () => socket.close(), async js(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value;
  } };
}
async function until(run) { for (let i = 0; i < 150; i++) { if (await run()) return; await pause(100); } throw new Error('App did not become ready'); }
(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-tree-'));
  const empty = path.join(scratch, 'empty'), vault = path.join(scratch, 'large');
  await fs.mkdir(empty); await fs.mkdir(vault);
  await fs.writeFile(path.join(empty, 'Welcome.md'), '# Welcome');
  const content = '# Research note\n\n' + 'A substantial note with [[links]], ordinary prose, and searchable vocabulary.\n'.repeat(900);
  await Promise.all(Array.from({length:600}, (_,i) => fs.writeFile(path.join(vault, `Note ${i}.md`), content)));
  await fs.writeFile(path.join(vault, 'Feeds.md'), '---\nintegra: feeds\n---\n## Sources\n');
  const debug = await port(), inspect = await port();
  const child = spawn(path.join(ROOT, 'node_modules/.bin/electron'), [source, '--vault', empty, '--open', 'Welcome.md',
    '--use-mock-keychain', '--assistant-demo', `--user-data-dir=${path.join(scratch, 'profile')}`,
    `--remote-debugging-port=${debug}`, `--inspect=${inspect}`], {cwd: ROOT, detached:true, stdio:['ignore','ignore','pipe']});
  let page, main, output=''; child.stderr.on('data', d => {output += d;});
  try {
    let target, mainTarget;
    await until(async () => {
      try { target ||= (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find(t=>t.url.includes('index.html')); } catch {}
      try { mainTarget ||= (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch {}
      return target && mainTarget;
    });
    main = await session(mainTarget.webSocketDebuggerUrl);
    await main.js(`process.mainModule.require('electron').dialog.showMessageBox = async()=>({response:1});true`);
    page = await session(target.webSocketDebuggerUrl);
    await until(() => page.js(`!!document.querySelector('#editor-host .cm-content')`));
    const samples=[];
    for(let i=0;i<3;i++) {
      await main.js(`process.mainModule.require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(empty)}]});true`);
      await page.js(`(async()=>{const root=await window.integra.vault.pick();window.dispatchEvent(new CustomEvent('integra:vault-opened',{detail:root}));})()`);
      await until(()=>page.js(`!!document.querySelector('#tree [data-path="Welcome.md"]')&&!document.querySelector('#tree [data-path="Note 0.md"]')`));
      await main.js(`process.mainModule.require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(vault)}]});true`);
      samples.push(await page.js(`(async()=>{
        const t=performance.now();
        await window.integra.vault.pick();
        const opened=performance.now();
        const nodes=await window.integra.vault.tree();
        const listed=performance.now();
        window.dispatchEvent(new CustomEvent('integra:vault-opened',{detail:${JSON.stringify(vault)}}));
        while(![...document.querySelectorAll('#tree [data-path]')].some(n=>n.dataset.path==='Note 0.md')&&performance.now()-listed<10000)await new Promise(requestAnimationFrame);
        return {openMs:opened-t,treeMs:listed-opened,visibleMs:performance.now()-t,count:nodes.length,feedHidden:!nodes.some(n=>n.path==='Feeds.md')};
      })()`));
      await pause(150);
    }
    const filtersFeeds=await fs.access(path.join(source,'src/main/hiddenNotes.js')).then(()=>true,()=>false);
    const result={source,notes:600,noteBytes:Buffer.byteLength(content),filtersFeeds,samples};
    await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
    assert.ok(samples.every(s=>s.count===(filtersFeeds?600:601)&&s.feedHidden===filtersFeeds),'all notes visible; feed filtering matches this version');
  } catch(error) {console.error(error,output.slice(-1500));process.exitCode=1;}
  finally {page?.close();main?.close();try{process.kill(-child.pid,'SIGTERM');}catch{}await fs.rm(scratch,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
