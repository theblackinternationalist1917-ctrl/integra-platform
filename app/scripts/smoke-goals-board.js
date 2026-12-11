'use strict';
// Exercise the real renderer and host in an isolated app profile through Electron's CDP port.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-board-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Purpose.md'), '# Shared direction\n\nCollect evidence, then write a report.');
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
    await evaluate(`window.boardFixture = await window.integra.goals.save({title:'Evidence into action', points:false, overview:{kind:'inline',content:'# Our purpose\\n\\nBuild a well-supported report together.',note:null}, children:[
      {id:'frame001',kind:'frame',title:'Research',children:[{id:'task001',title:'Collect primary sources',detail:'Find evidence for the central claims.',children:[]},{id:'task002',kind:'milestone',title:'Agree on the outline',children:[]}]},
      {id:'task003',title:'Write the report',detail:'Make the argument clear enough to review.',children:[]}]})`);
    // Goals keeps both side panels in place; closing it restores the previous note.
    await evaluate(`(async()=>{ document.querySelector('.row[data-path="Purpose.md"]')?.click(); })()`);
    await until(`document.getElementById('crumb').textContent.includes('Purpose')`);
    const sides = `JSON.stringify([document.getElementById('panel-left').dataset.open, document.getElementById('panel-right').dataset.open])`;
    const sidesBefore = await evaluate(sides);
    await evaluate('document.getElementById("toggle-goals").click()');
    await until(`${sides} === ${JSON.stringify(sidesBefore)} && !document.getElementById('editor-host').checkVisibility()`);
    await until('!!document.querySelector(".gh-card")');
    await evaluate('document.querySelector(".gh-card").click()');
    await until('document.querySelectorAll(".pb-card").length===2 && !!document.querySelector(".po .cm-editor")');
    const geometry = await evaluate(`(() => {const v=document.querySelector('.pb-viewport').getBoundingClientRect();return {height:v.height,width:v.width,text:document.querySelector('.po').textContent}})()`);
    assert.ok(geometry.height > 150 && geometry.width > 300); assert.match(geometry.text, /Our purpose/);
    // A frame is a stack on the board; clicking it opens its own page.
    await evaluate(`document.querySelector('[data-id="frame001"]').click()`);
    await until(`!!document.querySelector('[data-id="task001"]') && document.querySelector('.pb-crumbs').textContent.includes('Research')`);
    await evaluate(`document.querySelector('[data-id="task001"] .pb-open').click()`);
    await until('!document.querySelector(".pb-details").hidden');
    // Materials survive a real host save, including OS File objects from the preload.
    assert.ok(await evaluate(`[...document.querySelectorAll('.pb-details button')].some(b=>b.textContent==='Attach resources…')`));
    await evaluate(`(() => {const i=document.querySelector('.pb-attach input');i.value='Purpose.md';[...document.querySelectorAll('.pb-attach button')].find(b=>b.textContent==='Add link').click()})()`);
    await until(`document.querySelectorAll('.pb-material-row').length===1`);
    await evaluate(`(() => {const dt=new DataTransfer();dt.setData('application/x-integra-paths',JSON.stringify(['Purpose.md']));document.querySelector('.pb-details').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}))})()`);
    await until(`document.querySelectorAll('.pb-material-row').length===1 && document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    const resource = path.join(scratch, 'Dropped evidence.pdf'); await fs.writeFile(resource, 'fixture PDF');
    await evaluate(`(() => {const i=document.createElement('input');i.type='file';i.id='resource-fixture';i.hidden=true;document.body.append(i)})()`);
    const dom = await command('DOM.getDocument');
    const input = await command('DOM.querySelector', { nodeId: dom.root.nodeId, selector: '#resource-fixture' });
    await command('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [resource] });
    await evaluate(`(() => {const dt=new DataTransfer();dt.items.add(document.getElementById('resource-fixture').files[0]);document.querySelector('.pb-details').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}))})()`);
    await until(`document.querySelectorAll('.pb-material-row').length===2 && document.querySelector('.pb-details').textContent.includes('Dropped evidence.pdf')`);
    const attached = await evaluate(`(await window.integra.goals.list()).find(p=>p.id===window.boardFixture.id).children[0].children[0].materials`);
    assert.equal(attached.length, 2); assert.ok(attached.some(m=>m.external && m.path===resource));

    await evaluate(`(() => {const input=document.querySelector('.pb-details input');input.value='Read the primary sources';input.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('.pb-details button')].find(b=>b.textContent==='Save card').click()})()`);
    await until(`document.querySelector('[data-id="task001"] .pb-card-title').textContent==='Read the primary sources'`);
    assert.ok(await evaluate(`document.querySelector('.pb-details').hidden`), 'saving a card goes back to the grid');
    await evaluate(`document.querySelector('.pb-toolbar [aria-label=Undo]').click()`);
    await until(`document.querySelector('[data-id="task001"] .pb-card-title').textContent==='Collect primary sources'`);
    await evaluate(`document.querySelector('.pb-toolbar [aria-label=Redo]').click()`);
    await until(`document.querySelector('[data-id="task001"] .pb-card-title').textContent==='Read the primary sources'`);
    await evaluate(`document.querySelector('[data-id="task001"] .pb-card-title').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    await until('!!document.querySelector(".pb-rename")');
    await evaluate(`(() => {const i=document.querySelector('.pb-rename');i.value='Read and compare primary sources';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`);
    await until(`document.querySelector('[data-id="task001"] .pb-card-title')?.textContent==='Read and compare primary sources'`);
    await evaluate(`[...document.querySelectorAll('.pb-crumb')].find(b=>b.textContent==='Board').click()`);
    await until(`!!document.querySelector('[data-id="frame001"]')`);
    // The board is a fixed, ordered view. Dragging a card to the left side of another puts it first;
    // Alt + → moves it back one place; undo and redo step the order.
    const top = `(async()=>{const d=await window.integra.boards.inspect({plan:window.boardFixture.id});const at=id=>d.board.positions[id]||{x:0,y:0};return d.nodes.filter(n=>n.parent===null).sort((a,b)=>at(a.id).y-at(b.id).y||at(a.id).x-at(b.id).x).map(n=>n.id).join()})()`;
    await pause(500); // the cards' entrance has settled
    const grab = await evaluate(`(() => {const b=document.querySelector('[data-id="task003"] .pb-card-title').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    const slot = await evaluate(`(() => {const b=document.querySelector('[data-id="frame001"]').getBoundingClientRect();return {x:b.left+12,y:b.top+b.height/2}})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: grab.x, y: grab.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: grab.x + (slot.x - grab.x) * i / 8, y: grab.y + (slot.y - grab.y) * i / 8, button: 'left', buttons: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: slot.x, y: slot.y, button: 'left', clickCount: 1 });
    await until(`(await ${top}) === 'task003,frame001'`);
    await until(`document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    await evaluate(`document.querySelector('[data-id="task003"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',altKey:true,bubbles:true}))`);
    await until(`(await ${top}) === 'frame001,task003'`);
    await until(`document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    await evaluate(`document.querySelector('.pb-toolbar [aria-label=Undo]').click()`);
    await until(`(await ${top}) === 'task003,frame001'`);
    await until(`document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    await evaluate(`document.querySelector('.pb-toolbar [aria-label=Redo]').click()`);
    await until(`(await ${top}) === 'frame001,task003'`);
    await until(`document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    await evaluate(`document.querySelector('[data-id="frame001"]').click()`);
    await until(`!!document.querySelector('[data-id="task001"] .pb-complete')`);
    await evaluate(`document.querySelector('[data-id="task001"] .pb-complete').click()`);
    await until(`document.querySelector('[data-id="task001"]').classList.contains('is-done')`);
    // The Overview is a page of its own.
    await evaluate(`[...document.querySelectorAll('.pb-view')].find(b=>b.textContent==='Overview').click()`);
    await until(`!document.querySelector('.pb-overview-host').hidden && document.querySelector('.pb-work').hidden`);
    // It reads by default; the pencil makes it an editor (this once froze the app) with ways to save below.
    await evaluate(`document.querySelector('.po [aria-label=Edit]').click()`);
    await until(`document.querySelector('.po').classList.contains('is-editing') && !!document.querySelector('.po-actions')`);
    await command('Input.insertText', { text: ' Edited here.' });
    await evaluate(`[...document.querySelectorAll('.po-actions button')].find(b=>b.textContent==='Save').click()`);
    await until(`(async()=>{const r=await window.integra.boards.overview({plan:window.boardFixture.id});return (r.content||'').includes('Edited here.') && !document.querySelector('.po').classList.contains('is-editing')})()`);
    // Save as a note: the note is made, bookmarked at once, and listed in the tree.
    await evaluate(`document.querySelector('.po [aria-label=Edit]').click()`);
    await until('!!document.querySelector(".po-actions")');
    await evaluate(`[...document.querySelectorAll('.po-actions button')].find(b=>b.textContent.startsWith('Save as a note')).click()`);
    await until('!!document.querySelector(".pb-overview-host dialog[open] button.g-primary")');
    await evaluate(`document.querySelector('.pb-overview-host dialog[open] button.g-primary').click()`);
    await until(`(async()=>(await import('./js/bookmarks.js')).hasBookmark((await window.integra.boards.notes()).notes.find(p=>p.path.endsWith('Overview.md'))?.path))()`);
    await until(`[...document.querySelectorAll('#panel-left .row')].filter(r=>r.textContent.includes('Overview')).length >= 2`);
    await until(`[...document.querySelectorAll('.po button')].some(b=>b.textContent==='Unlink')`);
    await evaluate(`[...document.querySelectorAll('.po button')].find(b=>b.textContent==='Unlink').click()`);
    await until('!!document.querySelector(".po [aria-label=Edit]")');
    await evaluate(`document.querySelector('.po [aria-label=Edit]').click()`);
    await until('!!document.querySelector(".po-actions")');
    await evaluate(`(async()=>{await (await import('./js/bookmarks.js')).setBookmark('Purpose.md',true); [...document.querySelectorAll('.po button')].find(b=>b.textContent==='Use a note…').click()})()`);
    await until('!!document.querySelector(".pb-overview-host dialog[open] option")');
    await evaluate(`(() => {const sel=document.querySelector('.pb-overview-host dialog select');sel.value=[...sel.options].find(o=>o.textContent==='Purpose.md').value;[...document.querySelectorAll('.pb-overview-host dialog button')].find(b=>b.textContent==='Use note').click()})()`);
    await until(`document.querySelector('.po').textContent.includes('Shared direction')`);
    await evaluate(`(() => {document.querySelector('.pb-details button').click(); if (document.querySelector('.pb-outline').hidden) throw new Error('outline should be open by default')})()`);
    // Mouse only: double-click empty ground adds a goal there; dragging it onto a stack files it inside.
    await evaluate(`[...document.querySelectorAll('.pb-view')].find(b=>b.textContent==='Board').click()`);
    await evaluate(`[...document.querySelectorAll('.pb-crumb')].find(b=>b.textContent==='Board')?.click()`);
    await until(`!!document.querySelector('[data-id="frame001"]') && document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    const ground = await evaluate(`(() => {const v=document.querySelector('.pb-viewport').getBoundingClientRect();return {x:v.left+60,y:v.bottom-60}})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: ground.x, y: ground.y, button: 'left', clickCount: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ground.x, y: ground.y, button: 'left', clickCount: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: ground.x, y: ground.y, button: 'left', clickCount: 2 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ground.x, y: ground.y, button: 'left', clickCount: 2 });
    await until(`document.querySelectorAll('.pb-card').length===3 && document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    // A new card is named in place.
    await until('!!document.querySelector(".pb-rename")');
    await evaluate(`document.querySelector('.pb-rename').blur()`);
    await until(`!document.querySelector('.pb-rename') && document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    const added = await evaluate(`[...document.querySelectorAll('.pb-card')].find(c=>!['frame001','task003'].includes(c.dataset.id)).dataset.id`);
    const from = await evaluate(`(() => {const b=document.querySelector('[data-id="${added}"] .pb-card-head').getBoundingClientRect();return {x:b.left+80,y:b.top+8}})()`);
    const to = await evaluate(`(() => {const b=document.querySelector('[data-id="frame001"]').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8, button: 'left', buttons: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
    await until(`(await window.integra.boards.inspect({plan:window.boardFixture.id})).nodes.find(n=>n.id==='${added}')?.parent==='frame001'`);
    // Shift-select both cards on the board, then right-click → Group into a frame.
    await until(`document.querySelector('.pb').getAttribute('aria-busy')==='false' && !!document.querySelector('[data-id="task003"]')`);
    for (const [id, shift] of [['task003', true], ['frame001', true]]) {
      const p = await evaluate(`(() => {const c=document.querySelector('[data-id="${id}"]');c.scrollIntoView({block:'nearest',inline:'nearest'});const b=c.querySelector('.pb-card-foot, .pb-card-detail').getBoundingClientRect();return {x:b.left+4,y:b.top+4}})()`);

      await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers: shift ? 8 : 0 });
      await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers: shift ? 8 : 0 });
    }
    await until(`document.querySelectorAll('.pb-card.is-selected').length===2`);
    const q = await evaluate(`(() => {const b=document.querySelector('[data-id="task003"]').getBoundingClientRect();return {x:b.left+40,y:b.top+40}})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'right', clickCount: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'right', clickCount: 1 });
    await evaluate(`[...document.querySelectorAll('.ex-menu-item')].find(b=>b.textContent.startsWith('Group')).click()`);
    await until(`(await window.integra.boards.inspect({plan:window.boardFixture.id})).nodes.filter(n=>n.parent===null).length===1`);
    await until('!!document.querySelector(".pb-rename")');
    await evaluate(`(() => {const i=document.querySelector('.pb-rename');i.value='Everything';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`);
    await until(`(await window.integra.boards.inspect({plan:window.boardFixture.id})).nodes.some(n=>n.parent===null&&n.title==='Everything')`);
    // The view is fixed: nothing runs off to the side; a right-click on an outline row gives the card's menu.
    assert.ok(await evaluate(`(() => {const v=document.querySelector('.pb-viewport');return v.scrollWidth <= v.clientWidth + 1})()`), 'no sideways overflow');
    const row = await evaluate(`(() => {const b=[...document.querySelectorAll('.pb-row')].find(r=>r.textContent==='Write the report').getBoundingClientRect();return {x:b.left+20,y:b.top+8}})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: row.x, y: row.y, button: 'right', clickCount: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: row.x, y: row.y, button: 'right', clickCount: 1 });
    await until(`[...document.querySelectorAll('.ex-menu-item')].some(b=>b.textContent.startsWith('Open details'))`);
    await evaluate(`[...document.querySelectorAll('.ex-menu-item')].find(b=>b.textContent.startsWith('Open details')).click()`);
    await until(`!document.querySelector('.pb-details').hidden && document.querySelector('.pb-title-field').value==='Write the report'`);
    // The plan beside the board sets the order: drag a row onto the top edge of another and it goes first.
    await evaluate(`document.querySelector('.pb-close')?.click()`);
    const kidsOf = `(async()=>{const d=await window.integra.boards.inspect({plan:window.boardFixture.id});const at=id=>d.board.positions[id]||{x:0,y:0};return d.nodes.filter(n=>n.parent==='frame001').sort((a,b)=>at(a.id).y-at(b.id).y||at(a.id).x-at(b.id).x).map(n=>n.id).join()})()`;
    await evaluate(`(async()=>{const d=await window.integra.boards.inspect({plan:window.boardFixture.id}); await window.integra.boards.apply({operationId:crypto.randomUUID(),source:d.source,expectedRevision:d.revision,changes:[{action:'addCard',title:'Second step',parent:'frame001'}]});})()`);
    await until(`!!document.querySelector('.pb-row') && [...document.querySelectorAll('.pb-row')].some(r=>r.textContent==='Second step') && document.querySelector('.pb').getAttribute('aria-busy')==='false'`);
    const firstKid = (await evaluate(kidsOf)).split(',')[0], lastKid = (await evaluate(kidsOf)).split(',').at(-1);
    const rowAt = (id, f) => evaluate(`(() => {const b=document.querySelector('.pb-row[data-row="${id}"]').getBoundingClientRect();return {x:b.left+40,y:b.top+b.height*${f}}})()`);
    await pause(500); // let the rows finish gliding into place before aiming at them
    const lift = await rowAt(lastKid, 0.5), land = await rowAt(firstKid, 0.12);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', x: lift.x, y: lift.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lift.x, y: lift.y + (land.y - lift.y) * i / 6, button: 'left', buttons: 1 });
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: land.x, y: land.y, button: 'left', clickCount: 1 });
    await until(`(await ${kidsOf}).startsWith('${lastKid}')`);
    assert.equal(await evaluate(`document.querySelector('.pb-outline .pb-label').textContent`), 'Plan');
    // …and the right panel's Up next follows the same order.
    await evaluate(`document.getElementById('view-path').click()`);
    const titleOf = id => evaluate(`(async()=>(await window.integra.boards.inspect({plan:window.boardFixture.id})).nodes.find(n=>n.id==='${id}').title)()`);
    const moved = await titleOf(lastKid), other = await titleOf('task002');
    await until(`(() => {const t=[...document.querySelectorAll('.gp-title')].map(e=>e.textContent);return t.includes(${JSON.stringify(moved)}) && t.indexOf(${JSON.stringify(moved)}) < t.indexOf(${JSON.stringify(other)})})()`);
    await evaluate('document.getElementById("toggle-goals").click()');
    await until(`${sides} === ${JSON.stringify(sidesBefore)} && document.getElementById('crumb').textContent.includes('Purpose') && document.querySelector('.goals').hidden`);
    await evaluate('document.getElementById("toggle-goals").click()');
    await until('!document.querySelector(".goals").hidden');
    const shot = process.env.INTEGRA_BOARD_SHOT || path.join(root, 'node_modules/.cache/board-smoke.png');
    await fs.mkdir(path.dirname(shot), { recursive: true });
    const image = await command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(shot, Buffer.from(image.data, 'base64'));
    await evaluate(`document.querySelector('.gv-tab[data-page=groups]').click()`);
    await until(`document.querySelector('.group-homes').textContent.includes('Open a shared vault')`);
    await evaluate(`document.querySelector('.gv-tab[data-page=board]').click()`);
    await until(`!document.querySelector('.gv-board').hidden && document.querySelectorAll('.pb-card').length>0`);
    assert.deepEqual(errors, []); console.log(`Board smoke passed: vault and external goal attachments, inline/details editing, add by double-click, drop onto a stack, group a selection, fixed view, outline right-click, plan drag order (Up next follows), drag to reorder, keyboard reorder, undo/redo, completion, Overview read/edit/save, save as a bookmarked note, linked Markdown Overview, panels stay in place and the covered note returns. Screenshot: ${shot}`);
  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
