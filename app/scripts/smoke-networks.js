'use strict';
// Real independent window, shortcut and IPC, a disposable solo vault/profile, and loopback-only peer discovery.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const integrationOnly = process.argv.includes('--integration-only');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-networks-smoke-'));
  const vault = path.join(scratch, 'Solo'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Research.md'), '# Private research\n\nWork to publish selectively.');
  await fs.writeFile(path.join(vault, 'Other.md'), '# A different file\n\nOnly share this when selected.');
  const pdfStream = 'BT /F1 14 Tf 20 250 Td (Network PDF) Tj ET';
  const pdfObjects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${pdfStream.length} >>\nstream\n${pdfStream}\nendstream`];
  let pdf = '%PDF-1.4\n', pdfOffsets = [0];
  for (const [i, object] of pdfObjects.entries()) { pdfOffsets.push(Buffer.byteLength(pdf)); pdf += `${i+1} 0 obj\n${object}\nendobj\n`; }
  const pdfXref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${pdfOffsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdfXref}\n%%EOF\n`;
  await fs.writeFile(path.join(vault, 'Paper.pdf'), pdf);
  await fs.writeFile(path.join(vault, 'Pixel.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRP8AAAAASUVORK5CYII=', 'base64'));

  const testnet = await require('hyperdht/testnet')(3, { host: '127.0.0.1' });
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(require('electron'), ['.', '--use-mock-keychain', '--vault', vault, '--open', 'Research.md', `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`],
    { cwd: root, detached: true, env: { ...process.env, INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map(n => `${n.host}:${n.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', socket, sequence = 0; const requests = new Map();
  child.stdout.on('data', b => { log += b; }); child.stderr.on('data', b => { log += b; });
  const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression: `(async()=>(${expression}))()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const until = async expression => { const start = Date.now(); while (Date.now() - start < 25000) { if (await evaluate(expression)) return; await pause(80); } throw new Error(`Timed out: ${expression}\n${await evaluate(`JSON.stringify({body:document.body.textContent.slice(0,1800),tree:document.getElementById('tree')?.textContent,crumb:document.getElementById('crumb')?.textContent})`)}\n${log.slice(-2500)}`); };
  const click = text => evaluate(`[...document.querySelectorAll('.networks button')].find(b=>b.textContent===${JSON.stringify(text)}||b.querySelector(':scope > span:not(.net-nav-count)')?.textContent===${JSON.stringify(text)})?.click()`);
  try {
    let target;
    for (let n = 0; n < 150; n++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && p.url.endsWith('index.html')); } catch {} if (target) break; await pause(100); }
    assert.ok(target); socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const value = JSON.parse(event.data); if(value.method==='Runtime.exceptionThrown')log+='\n[exception]'+JSON.stringify(value.params.exceptionDetails); const waiting = requests.get(value.id); if (waiting) { requests.delete(value.id); value.error ? waiting.reject(new Error(value.error.message)) : waiting.resolve(value.result); } });
    await command('Runtime.enable');
    await until(`!!document.getElementById('toggle-networks') && !!document.querySelector('.cm-content')`);
    const mainSocket = socket;
    const onMain = async expression => { const current = socket; socket = mainSocket; try { return await evaluate(expression); } finally { socket = current; } };
    const mainUntil = async expression => { const current = socket; socket = mainSocket; try { await until(expression); } finally { socket = current; } };
    await until(`document.getElementById('vault-name').textContent==='Solo' && !!document.querySelector('.cm-content')`);
    await until(`!!document.querySelector('.row[data-path="Research.md"]') && document.getElementById('crumb').textContent==='Research.md'`);
    await pause(200);
    assert.equal(await evaluate(`document.querySelectorAll('.network-entry').length`), 0, 'standalone network buttons do not crowd the vault footer');
    assert.equal(await evaluate(`document.getElementById('toggle-networks').parentElement.className`), 'sidebar-footer-actions');
    assert.ok(await evaluate(`(()=>{const v=document.getElementById('vault-switcher').getBoundingClientRect(),a=document.querySelector('.sidebar-footer-actions').getBoundingClientRect();return v.width>70 && v.right<=a.left})()`), 'the vault name keeps usable space beside the tool icons');
    await evaluate(`document.getElementById('vault-switcher').click()`);
    await until(`document.getElementById('vault-menu').matches(':popover-open')`);
    assert.equal(await evaluate(`document.getElementById('vault-menu').textContent.includes('Networks')`), false, 'the vault picker only handles vaults');
    await evaluate(`document.getElementById('vault-switcher').click()`);
    await evaluate(`(()=>{window.__rightBeforeNetworks=document.getElementById('panel-right').dataset.open;const b=document.getElementById('toggle-networks');b.focus();b.click()})()`);
    await until(`!document.querySelector('.network-compact').hidden`);
    assert.equal(await evaluate(`document.getElementById('toggle-networks').getAttribute('aria-expanded')`), 'true');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await until(`document.querySelector('.network-compact').hidden`);
    assert.equal(await evaluate(`document.getElementById('toggle-networks').getAttribute('aria-expanded')`), 'false');
    assert.equal(await evaluate(`document.activeElement.id`), 'toggle-networks', 'closing the panel restores focus to its trigger');
    await evaluate(`document.getElementById('toggle-networks').click()`);
    await until(`!document.querySelector('.network-compact').hidden`);
    assert.ok(await evaluate(`(()=>{const n=document.querySelector('.network-compact').getBoundingClientRect(),c=document.querySelector('.center').getBoundingClientRect();return Math.abs(n.width-c.width)<2 && Math.abs(n.height-c.height)<2 && Math.abs(n.left-c.left)<2})()`), 'Networks fills the center pane');
    await evaluate(`document.getElementById('toggle-browser').click()`);
    await until(`document.querySelector('.network-compact').hidden && document.getElementById('toggle-browser').getAttribute('aria-pressed')==='true'`);
    await evaluate(`document.getElementById('toggle-networks').click()`);
    await until(`!document.querySelector('.network-compact').hidden && document.getElementById('toggle-browser').getAttribute('aria-pressed')==='false'`);
    await evaluate(`document.querySelector('.row[data-path="Research.md"]').click()`);
    await until(`document.querySelector('.network-compact').hidden`);
    await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'w',ctrlKey:true,bubbles:true}))`);
    await until(`!document.getElementById('empty-state').hidden`);
    await evaluate(`document.querySelector('.es-option[data-action="openNetworks"]').click()`);
    await until(`!document.querySelector('.network-compact').hidden`);
    assert.equal(await evaluate(`document.getElementById('panel-right').dataset.open`), await evaluate(`window.__rightBeforeNetworks`), 'Networks preserves the assistant sidebar');
    await evaluate(`document.querySelector('.network-compact-head button[aria-label="Close Networks view"]').click()`);
    await evaluate(`(()=>{document.activeElement?.blur();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'I',shiftKey:true,bubbles:true}))})()`);
    await until(`!!document.querySelector('.network-compact') && !document.querySelector('.network-compact').hidden`);
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).some(t=>t.url.endsWith('networks.html')), false, 'Shift+I stays in the current window');
    assert.ok(await evaluate(`Math.abs(document.querySelector('.network-compact').getBoundingClientRect().width-document.querySelector('.center').getBoundingClientRect().width)<2`));
    await evaluate(`document.querySelector('.network-compact-head button').click()`);
    let networkTarget;
    for (let n = 0; n < 150; n++) { networkTarget = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.url.endsWith('networks.html')); if (networkTarget) break; await pause(100); }
    assert.ok(networkTarget, 'Full window opens the independent Networks window');
    socket = new WebSocket(networkTarget.webSocketDebuggerUrl); await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const value = JSON.parse(event.data), waiting = requests.get(value.id); if (waiting) { requests.delete(value.id); value.error ? waiting.reject(new Error(value.error.message)) : waiting.resolve(value.result); } });
    await until(`!!document.querySelector('.networks')`);
    await click('Create network');
    await until(`!!document.querySelector('.net-dialog')`);
    await evaluate(`(()=>{const f=document.querySelector('.net-dialog form'),inputs=f.querySelectorAll('input');inputs[0].value='Field research';inputs[1].value='Alice';f.querySelector('textarea').value='Shared goals, knowledge, and reusable assets.';f.requestSubmit()})()`);
    await until(`document.querySelector('[data-net="breadcrumb"]').textContent==='Field research' && !document.querySelector('.net-dialog')`);
    assert.equal(await onMain(`(await integra.vault.recent()).last`), vault, 'creating a network leaves the solo vault selected');
    if (!integrationOnly) for (const [view, label, selector] of [['goals','Goals','.net-native-stage .goals'],['curriculum','Curriculum','.net-native-stage .curriculum'],['atlas','Atlas','.net-native-stage .atlas-view'],['news','Newsfeed','.net-native-stage .news'],['community','Chatrooms','.net-native-stage .community']]) {
      await evaluate(`[...document.querySelectorAll('.net-tool-nav button')].find(b=>b.querySelector('span').textContent===${JSON.stringify(label)}).click()`);
      assert.equal(await evaluate(`document.querySelector('.net-tool-nav button[aria-current="page"] span').textContent`), label, 'the open tool is marked in the sidebar');
      await until(`!document.querySelector('.net-native').hidden && !!document.querySelector(${JSON.stringify(selector)})`);
      await pause(350);
      const status = await evaluate(`document.querySelector('[data-net="status"]').textContent`);
      assert.ok(!/not available|couldn't|Cannot read|undefined/.test(status), `${view}: ${status}`);
      if (view === 'atlas') {
        await evaluate(`(()=>{const b=[...document.querySelectorAll('.net-native button')].find(b=>b.textContent==='New atlas');window.__atlasNew=!!b;})()`);
      }
      await click('Network');
      await until(`document.querySelector('.net-native').hidden`);
      assert.equal(await onMain(`(await integra.vault.recent()).last`), vault, `${view} did not switch the solo vault`);
    }
    const id = await evaluate(`(await integra.networks.list()).networks[0].id`);
    await onMain(`document.querySelector('.row[data-path="Other.md"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:160}))`);
    assert.equal(await onMain(`!![...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…')`), true, 'the file context menu offers publication without opening the file');
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…').click()`);
    let review = false;
    for(let n=0;n<80;n++){review=await onMain(`!!document.querySelector('.net-dialog')`);if(review)break;await pause(80);}assert.ok(review);
    assert.ok((await onMain(`document.querySelector('.net-dialog .net-hint').textContent`)).includes('Other.md'), 'review names the context-menu file');
    assert.equal(await onMain(`document.querySelector('.net-dialog input').value`), 'Other');
    await onMain(`[...document.querySelectorAll('.net-dialog button')].find(b=>b.textContent==='Cancel').click()`);
    assert.equal(await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.some(r=>r.kind==='work')`), false, 'cancelling the review shares nothing');
    await onMain(`(()=>{if(!document.querySelector('.network-compact').hidden)document.getElementById('toggle-networks').click();document.querySelector('.row[data-path="Research.md"]').click()})()`);
    for(let n=0;n<80;n++){if(await onMain(`!!document.querySelector('#toolbar-host button[aria-label="Note actions"]') && document.getElementById('empty-state').hidden`))break;await pause(80);}
    await onMain(`document.querySelector('#toolbar-host button[aria-label="Note actions"]').click()`);
    for(let n=0;n<80;n++){if(await onMain(`!!document.querySelector('.ex-menu')`))break;await pause(80);}
    assert.equal(await onMain(`!![...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…')`), true, 'Note actions offers publication');
    const networkSocket = socket; socket = mainSocket;
    await command('Page.bringToFront');
    await pause(220);
    const integrationShot = await command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(root, 'build', 'network-vault-integration.png'), Buffer.from(integrationShot.data, 'base64'));
    socket = networkSocket;
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…').click()`);
    for(let n=0;n<80;n++){if(await onMain(`!!document.querySelector('.net-dialog')`))break;await pause(80);}
    assert.ok((await onMain(`document.querySelector('.net-dialog .net-hint').textContent`)).includes('Research.md'));
    await onMain(`(()=>{const f=document.querySelector('.net-dialog form');f.querySelector('input').value='Research contribution';f.querySelector('textarea').value='For our common project';f.requestSubmit()})()`);
    for(let n=0;n<80;n++){if(await onMain(`!document.querySelector('.net-dialog')`))break;await pause(80);}
    assert.equal(await onMain(`!!document.querySelector('.net-dialog')`), false, 'publication completes through the note menu');
    assert.equal(await onMain(`(await integra.vault.recent()).last`), vault, 'publishing keeps the solo vault selected');
    assert.equal(await onMain(`document.getElementById('network-file-actions').parentElement.id`), 'editor-head');
    assert.equal(await onMain(`document.getElementById('network-file-actions').nextElementSibling.id`), 'toggle-right', 'file network actions occupy the requested header space');
    await onMain(`document.getElementById('network-file-actions').click()`);
    assert.ok(await onMain(`[...document.querySelectorAll('.ex-menu button')].some(b=>b.textContent==='Publish as core document…')`));
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish as core document…').click()`);
    await mainUntil(`document.querySelector('.net-dialog h2')?.textContent==='Choose a network'`);
    await onMain(`document.querySelector('.net-dialog form').requestSubmit()`);
    await mainUntil(`document.querySelector('.net-dialog h2')?.textContent==='New core document'`);
    assert.ok((await onMain(`document.querySelector('.net-dialog textarea').value`)).includes('# Private research'));
    await onMain(`(()=>{const f=document.querySelector('.net-dialog form');f.querySelector('input').value='Header core';f.requestSubmit()})()`);
    await mainUntil(`!document.querySelector('.net-dialog')`);
    assert.ok((await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.find(r=>r.title==='Header core')`)).body.includes('Private research'));
    await onMain(`document.querySelector('.row[data-path="Paper.pdf"]').click()`);
    await mainUntil(`!!document.querySelector('.pdf-reader canvas')`);
    await onMain(`document.getElementById('network-file-actions').click()`);
    assert.ok(await onMain(`[...document.querySelectorAll('.ex-menu button')].some(b=>b.textContent==='Paper.pdf')`), 'the header follows the PDF selected in the tree');
    assert.equal(await onMain(`[...document.querySelectorAll('.ex-menu button')].some(b=>b.textContent==='Publish as core document…')`), false, 'PDFs do not offer text-only publication');
    socket = mainSocket; await command('Page.bringToFront'); await pause(200);
    const fileHeaderShot = await command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(root, 'build', 'network-file-header-smoke.png'), Buffer.from(fileHeaderShot.data, 'base64')); socket = networkSocket;
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…').click()`);
    await mainUntil(`!!document.querySelector('.net-dialog')`);
    assert.ok((await onMain(`document.querySelector('.net-dialog .net-hint').textContent`)).includes('Paper.pdf'));
    await onMain(`(()=>{const f=document.querySelector('.net-dialog form');f.querySelector('input').value='PDF contribution';f.requestSubmit()})()`);
    await mainUntil(`!document.querySelector('.net-dialog')`);
    const pdfPublication = await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.find(r=>r.title==='PDF contribution')`);
    assert.equal(pdfPublication.files[0].path, 'Paper.pdf'); assert.equal(pdfPublication.files[0].bytes, Buffer.byteLength(pdf));
    await onMain(`document.getElementById('network-file-actions').click()`);
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish as document template…').click()`);
    await mainUntil(`document.querySelector('.net-dialog h2')?.textContent==='Choose a network'`);
    await onMain(`document.querySelector('.net-dialog form').requestSubmit()`);
    await mainUntil(`document.querySelector('.net-dialog h2')?.textContent==='New document template'`);
    assert.ok((await onMain(`document.querySelector('.net-dialog').textContent`)).includes('Paper.pdf'));
    await onMain(`document.querySelector('.net-dialog form').requestSubmit()`);
    await mainUntil(`!document.querySelector('.net-dialog')`);
    assert.equal(await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.find(r=>r.kind==='document-template').files[0].path`), 'Paper.pdf');
    await onMain(`(()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'M',ctrlKey:true,shiftKey:true,bubbles:true}))})()`);
    await mainUntil(`!!document.querySelector('.row[data-path="Pixel.png"]')`);
    await onMain(`document.querySelector('.row[data-path="Pixel.png"]').click()`);
    await mainUntil(`document.getElementById('crumb').textContent==='Pixel.png'`);
    await onMain(`document.getElementById('network-file-actions').click()`);
    assert.ok(await onMain(`[...document.querySelectorAll('.ex-menu button')].some(b=>b.textContent==='Pixel.png')`));
    await onMain(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent==='Publish to network…').click()`);
    await mainUntil(`!!document.querySelector('.net-dialog')`);
    assert.ok((await onMain(`document.querySelector('.net-dialog .net-hint').textContent`)).includes('Pixel.png'));
    await onMain(`[...document.querySelectorAll('.net-dialog button')].find(b=>b.textContent==='Cancel').click()`);
    await onMain(`document.querySelector('.row[data-path="Research.md"]').click()`);
    await mainUntil(`document.getElementById('crumb').textContent==='Research.md'`);


    await onMain(`document.getElementById('toggle-networks').click()`);
    for(let n=0;n<80;n++){if(await onMain(`!document.querySelector('.network-compact').hidden && document.querySelector('.network-compact .net-page-title')?.textContent==='Field research'`))break;await pause(80);}
    assert.equal(await onMain(`document.querySelectorAll('.network-compact .net-tool').length`), 5, 'both network surfaces offer the same five tools');
    assert.deepEqual(await onMain(`[...document.querySelectorAll('.network-compact .net-pair .net-panel h2')].map(h=>h.textContent)`), ['Shared notes', 'Published notes'], 'shared and published notes sit side by side');
    assert.ok(await onMain(`[...document.querySelectorAll('.network-compact .net-pair .net-card strong')].some(n=>n.textContent==='Research contribution')`), 'the published note is on Home');
    assert.deepEqual(await onMain(`[...document.querySelectorAll('.network-compact-foot button')].map(b=>b.textContent)`), ['Join', 'Manage in window'], 'the main window offers only what it is allowed to do');
    socket = mainSocket;
    await command('Page.bringToFront'); await pause(200);
    const centerShot = await command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(root, 'build', 'networks-center-smoke.png'), Buffer.from(centerShot.data, 'base64'));
    socket = networkSocket;
    if (integrationOnly) {
      const publication = await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.find(r=>r.title==='Research contribution')`);
      assert.equal(publication.files[0].path, 'Research.md');
      assert.equal(publication.title, 'Research contribution');
      assert.deepEqual(log.split('\n').filter(l => /\[renderer:error\]|\[networks:error\]/.test(l)), []);
      console.log('Network UI smoke passed: center-pane layout, view switching, grey outlines, Networks icon, shortcut, focus restoration, header file actions, note/PDF/image selection, core documents, templates, cancellation and publication.');
      return;
    }
    const treeDrag = await onMain(`(()=>{const row=document.querySelector('.tree .row[data-path="Research.md"]')||document.querySelector('.row[data-path="Research.md"]');const data=new DataTransfer();row.dispatchEvent(new DragEvent('dragstart',{dataTransfer:data,bubbles:true}));return data.getData('application/x-integra-network-drag')})()`);
    assert.ok(treeDrag, 'the file tree supplies a scoped network drag'); await onMain(`integra.networks.list()`);
    await click('Library'); await until(`!!document.querySelector('.networks [data-network-drop="core"]')`);
    await evaluate(`(()=>{const data=new DataTransfer();data.setData('application/x-integra-network-drag',${JSON.stringify(treeDrag)});document.querySelector('.networks [data-network-drop="core"]').dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}))})()`);
    await until(`!!document.querySelector('.net-dialog')`);
    assert.ok(await evaluate(`document.querySelector('.net-dialog textarea').value.includes('Private research')`));
    assert.equal(await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.some(r=>r.title==='Dropped core')`), false, 'a drop opens a review before publishing');
    await evaluate(`(()=>{const f=document.querySelector('.net-dialog form');f.querySelector('input').value='Dropped core';f.requestSubmit()})()`);
    await until(`!document.querySelector('.net-dialog')`);
    await onMain(`document.getElementById('toggle-explorer').click()`);
    let explorerReady=false;for(let n=0;n<80;n++){explorerReady=await onMain(`!!document.querySelector('.ex-item[data-path="Research.md"]')`);if(explorerReady)break;await pause(80);}assert.ok(explorerReady);
    const explorerDrag = await onMain(`(()=>{const row=document.querySelector('.ex-item[data-path="Research.md"]');const data=new DataTransfer();row.dispatchEvent(new DragEvent('dragstart',{dataTransfer:data,bubbles:true}));return data.getData('application/x-integra-network-drag')})()`);
    assert.ok(explorerDrag, 'the file explorer supplies a scoped network drag'); await onMain(`integra.networks.list()`);
    await onMain(`[...document.querySelectorAll('.network-compact-tabs button')].find(b=>b.textContent==='Library').click()`);
    await onMain(`(()=>{const data=new DataTransfer();data.setData('application/x-integra-network-drag',${JSON.stringify(explorerDrag)});document.querySelector('.network-compact [data-network-drop="document-template"]').dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}))})()`);
    let draft=false;for(let n=0;n<80;n++){draft=await onMain(`!!document.querySelector('.net-dialog')`);if(draft)break;await pause(80);}assert.ok(draft);
    await onMain(`document.querySelector('.net-dialog form').requestSubmit()`);
    let saved=false;for(let n=0;n<80;n++){saved=await onMain(`!document.querySelector('.net-dialog')`);if(saved)break;await pause(80);}assert.ok(saved);
    await onMain(`document.getElementById('toggle-explorer').click()`);
    assert.equal(await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.some(r=>r.kind==='document-template'&&r.files[0]?.path==='Research.md')`),true);
    await evaluate(`integra.networks.feature(${JSON.stringify(id)},'atlas:create',[{title:'Locally available network atlas'}])`);
    await evaluate(`integra.networks.feature(${JSON.stringify(id)},'boards:create',[{title:'Local network plan',native:true}])`);
    await evaluate(`integra.networks.feature(${JSON.stringify(id)},'news:createSet',[{title:'Local network feeds'}])`);
    for (const [view, button] of [['atlas','toggle-atlas'],['goals','toggle-goals'],['curriculum','toggle-curriculum'],['news','toggle-news']]) {
      await onMain(`document.getElementById(${JSON.stringify(button)}).click()`);
      const selector = view==='goals'?'.center > .goals:not(.curriculum)':view==='curriculum'?'.center > .curriculum':view==='atlas'?'.center > .atlas-view':'.center > .news';
      await onMain(`(()=>{const p=document.querySelector(${JSON.stringify(selector)});const s=p.querySelector('.network-variant-strip select');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      const started=Date.now(); let active=false;
      while(Date.now()-started<15000){ active=await onMain(`(()=>{const p=document.querySelector(${JSON.stringify(selector)});return p.classList.contains('network-variant-active') && p.querySelector('.net-native-stage')?.textContent.length>0})()`);if(active)break;await pause(80); }
      assert.ok(active, `${view} has a separate network variant`);
      assert.ok((await onMain(`document.querySelector(${JSON.stringify(selector)}).querySelector('.network-variant-status').textContent`)).includes('offline'));
      assert.equal(await onMain(`(await integra.vault.recent()).last`),vault);
    }
    await click('Published notes');
    await until(`document.querySelector('[data-net="content"]').textContent.includes('Research contribution')`);
    const published = await evaluate(`(await integra.networks.state(${JSON.stringify(id)})).resources.find(r=>r.title==='Research contribution')`);
    assert.equal(published.files[0].path, 'Research.md');
    assert.equal(published.files[0].base64, undefined, 'catalog does not expose attached bytes');
    assert.equal(await onMain(`(await integra.vault.recent()).last`), vault);
    assert.deepEqual((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(p => p.type === 'page').map(p => path.basename(p.url)).sort(), ['index.html', 'networks.html'].sort(), 'Networks has its own window');
    await click('Home');
    await pause(250);
    const shot = await command('Page.captureScreenshot', { format: 'png' });
    const artifact = path.join(root, 'build', 'networks-smoke.png'); await fs.mkdir(path.dirname(artifact), { recursive: true }); await fs.writeFile(artifact, Buffer.from(shot.data, 'base64'));
    socket = mainSocket;
    await evaluate(`(()=>{if(document.querySelector('.network-compact').hidden){document.activeElement?.blur();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'I',shiftKey:true,bubbles:true}))}})()`);
    await evaluate(`[...document.querySelectorAll('.network-compact-tabs button')].find(b=>b.textContent==='Home')?.click()`);
    await until(`document.querySelector('.network-compact .net-page-title')?.textContent==='Field research'`);
    // Search can find Chatrooms in the in-app view and open that exact network/tool.
    await evaluate(`(()=>{const s=document.querySelector('.network-compact .net-search input');s.value='chatrooms';s.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await until(`document.querySelector('.network-compact .net-page-title')?.textContent.includes('chatrooms')`);
    await evaluate(`[...document.querySelectorAll('.network-compact .net-row')].find(b=>b.textContent==='Chatrooms').click()`);
    socket = networkSocket;
    await until(`!document.querySelector('.net-native').hidden && !!document.querySelector('.net-native-stage .community') && document.querySelector('.net-tool-nav [aria-current="page"]')?.dataset.tool==='community'`);
    assert.equal(await onMain(`(await integra.vault.recent()).last`), vault, 'opening network chat keeps the personal vault');
    await click('Network');
    await until(`document.querySelector('.net-native').hidden`);
    socket = mainSocket;
    await evaluate(`(()=>{const s=document.querySelector('.network-compact .net-search input');s.value='';s.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await command('Page.bringToFront');
    const compact = await command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(root, 'build', 'networks-compact-smoke.png'), Buffer.from(compact.data, 'base64'));
    // Switching networks removes the previous network's actions before the next response arrives.
    socket = networkSocket;
    const other = await evaluate(`integra.networks.create({name:'Second network',alias:'Alice'})`);
    await until(`document.querySelectorAll('[data-net="networks"] button').length===2`);
    assert.ok(await evaluate(`(()=>{[...document.querySelectorAll('.net-network')].find(b=>b.querySelector('.net-network-name').textContent==='Second network').click();return !document.querySelector('.net-card')})()`));
    await until(`document.querySelector('.net-page-title')?.textContent==='Second network'`);
    await evaluate(`[...document.querySelectorAll('.net-network')].find(b=>b.querySelector('.net-network-name').textContent==='Field research').click()`);
    await until(`document.querySelector('.net-page-title')?.textContent==='Field research' && !!document.querySelector('.net-card')`);
    socket = mainSocket;
    await until(`document.querySelectorAll('.network-compact-chooser option').length===2`);
    assert.ok(await evaluate(`(()=>{const c=document.querySelector('.network-compact-chooser');c.value=${JSON.stringify(other)};c.dispatchEvent(new Event('change',{bubbles:true}));return !document.querySelector('.network-compact .net-card')})()`));
    await until(`document.querySelector('.network-compact .net-page-title')?.textContent==='Second network'`);
    await evaluate(`(()=>{const c=document.querySelector('.network-compact-chooser');c.value=${JSON.stringify(id)};c.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await until(`document.querySelector('.network-compact .net-page-title')?.textContent==='Field research' && !!document.querySelector('.network-compact .net-card')`);
    const errors = log.split('\n').filter(l => /\[renderer:error\]|\[networks:error\]/.test(l)); assert.deepEqual(errors, []);
    console.log('Networks smoke passed: center-pane Networks view, optional full window, 4 demarcated network variants, 5 existing tools, vault footer layout, contextual publishing and cancellation, focus restoration, solo-vault isolation, selective publication.'); console.log(artifact);
  } catch (e) { console.error(e.stack); console.error(log.slice(-5000)); throw e; }
  finally { socket?.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null && child.signalCode === null) await new Promise(r => child.once('close', r)); await testnet.destroy(); await fs.rm(scratch, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
