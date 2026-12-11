'use strict';
// Real renderer + production IPC services, backed by isolated authenticated peers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { setup, person, until } = require('../test/workflowSupport');
const { registerBoards } = require('../src/main/boards/register');
const { registerGroupsIpc } = require('../src/main/collabGroupsIpc');
const { GoalStore } = require('../src/main/goals/store');
const { Vault } = require('../src/main/vault');
const cleanup = []; let win, fixture;
app.setPath('userData', path.join(os.tmpdir(), `integra-groups-smoke-${process.pid}`));
const resource = p => pathToFileURL(path.join(__dirname, '../src/renderer', p)).href;
app.whenReady().then(async () => {
  try {
    const { a, members: [, b, c] } = await setup({ after: fn => cleanup.push(fn) }, 2);
    const vault = new Vault(); await vault.open(a.root); cleanup.push(() => vault.close());
    const goals = new GoalStore(path.join(a.dataDir, 'goals-smoke'));
    const workflows = { current: async () => a.workflows };
    const pins = { general: async () => ({ pins: [], canPin: true }) };
    registerBoards({ ipcMain, hostCalls: {}, getWindow: () => win, vault, workflows, goals, pins, dataDir: a.dataDir });
    registerGroupsIpc({ ipcMain, current: async () => ({ shared: a }), dialog: {}, getWindow: () => win });
    ipcMain.handle('courses:list', () => []);
    const cache = path.join(__dirname, '../node_modules/.cache'); await fs.mkdir(cache, { recursive: true });
    fixture = path.join(cache, 'groups-smoke.html');
    const html = await fs.readFile(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
    const importMap = html.match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
    const css = [...html.matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m => `<link rel="stylesheet" href="${resource(m[1])}">`).join('');
    await fs.writeFile(fixture, `<!doctype html><html><head><base href="${resource('index.html')}">${importMap}${css}<style>body{margin:0} .goals{height:100vh;position:relative;display:flex} #groups{overflow:auto;height:100vh} #board{height:100vh;width:100%} .po{min-height:300px}</style></head><body><section class="goals is-press"><div id="groups"></div><div id="board" hidden></div></section><p id="notice" role="status"></p></body></html>`);
    win = new BrowserWindow({ show: false, width: 1100, height: 820, webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(__dirname, '../src/main/preload.js') } });
    const errors = [];
    win.webContents.on('console-message', event => { if (event.level === 'error') { errors.push(event.message); console.error(event.message); } });
    await win.loadFile(fixture);
    const evaluate = async code => {
      const value = await win.webContents.executeJavaScript(`(async()=>{try{return await (0,eval)(${JSON.stringify(code)})}catch(e){return {__smokeError:e.stack}}})()`, true);
      if (value?.__smokeError) throw new Error(`${code.slice(0, 160)} :: ${value.__smokeError}`); return value;
    };
    const wait = async code => { try { await until(() => evaluate(code)); } catch(e) { console.error('WAIT', code, await evaluate(`JSON.stringify({notice:document.getElementById('notice').textContent,overviews:[...document.querySelectorAll('.po')].map(p=>({text:p.textContent,editing:p.className}))})`)); throw e; } };
    await evaluate(`(async()=>{
      const api=window.integra, {groupHomes}=await import(${JSON.stringify(resource('js/groupHomes.js'))}), {planBoard}=await import(${JSON.stringify(resource('js/planBoard.js'))});
      const notify=text=>{document.getElementById('notice').textContent=text};
      window.board=planBoard(document.getElementById('board'),{api,notify,getFiles:()=>[],openPath:()=>{},onChange:()=>{}});
      window.groups=groupHomes(document.getElementById('groups'),{api,notify,getFiles:()=>[],openPath:()=>{},openCurriculum:()=>{},openBoard:async key=>{const p=(await api.boards.list()).find(p=>p.key===key);document.getElementById('groups').hidden=true;document.getElementById('board').hidden=false;await window.board.load(p.source)}});
      await groups.load();
    })()`);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='New group').click()`);
    await wait(`!!document.querySelector('.ct-editor-name')`);
    await evaluate(`(()=>{const i=document.querySelector('.ct-editor-name');i.value='Research collective';i.dispatchEvent(new Event('input'));document.querySelector('.ct-editor').requestSubmit()})()`);
    await wait(`!!document.querySelector('.group-heading h2') && document.querySelector('.group-heading h2').textContent==='Research collective'`);
    // Publish actual membership through the production IPC, then reload the home.
    await evaluate(`(async()=>{const state=await integra.collab.groups(),g=state.groups[0];await integra.collab.saveGroup({id:g.id,name:g.name,people:['creator',${JSON.stringify(person(b))},${JSON.stringify(person(c))}],home:g.home,expectedRevision:g.home.revision});await groups.load()})()`);
    await evaluate(`[...document.querySelectorAll('.group-tabs button')].find(b=>b.textContent==='Boards').click()`);
    await wait(`[...document.querySelectorAll('button')].some(b=>b.textContent==='New shared board')`);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='New shared board').click()`);
    await wait(`!!document.querySelector('dialog[open]')`);
    await evaluate(`document.querySelector('dialog input').value='Evidence into action';[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='Create board').click()`);
    await wait(`!!document.querySelector('.pb') && !document.getElementById('board').hidden && window.board.doc?.title==='Evidence into action'`);
    await evaluate(`(async()=>{const d=board.doc;await integra.boards.apply({operationId:crypto.randomUUID(),source:d.source,expectedRevision:d.revision,changes:[{action:'addCard',title:'Read the primary sources'},{action:'addCard',title:'Agree on a shared outline'}]});await board.load(d.source)})()`);
    await evaluate(`document.querySelector('.pb-card .pb-open').click()`);
    await wait(`!!document.querySelector('.pb-responsibilities')`);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Manage responsibilities…').click()`);
    await wait(`!!document.querySelector('dialog[open] select')`);
    await evaluate(`(()=>{const select=document.querySelector('dialog select');select.value='assigned';select.dispatchEvent(new Event('change'));document.querySelectorAll('dialog .pb-person-options input').forEach(i=>i.checked=false);[...document.querySelectorAll('dialog .pb-person-options')].slice(0,2).forEach(r=>r.querySelector('input').checked=true);[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='Publish revision').click()})()`);
    await wait(`!document.querySelector('dialog[open]') && board.doc.responsibilities.length>=2`);
    assert.equal(await evaluate(`board.doc.nodes[0].policy`), 'assigned');
    await evaluate(`document.querySelector('.pb-close').click();document.querySelector('.pb-toolbar [aria-label="Manage shared phases"]').click()`);
    await wait(`!!document.querySelector('.pb-phase-work')`);
    await evaluate(`document.querySelectorAll('.pb-phase-work input').forEach(i=>i.checked=true);[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='Publish phase').click()`);
    await wait(`!document.querySelector('dialog[open]') && Object.keys(board.doc.progress.phases).length===1`);
    await win.webContents.executeJavaScript('document.fonts.ready');
    await fs.writeFile(path.join(cache, 'groups-board-smoke.png'), (await win.webContents.capturePage()).toPNG());
    await evaluate(`(async()=>{document.getElementById('board').hidden=true;document.getElementById('groups').hidden=false;await groups.load()})()`);
    await evaluate(`[...document.querySelectorAll('.group-tabs button')].find(b=>b.textContent==='Overview').click()`);
    await wait(`!!document.querySelector('.po')`);
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Write the Overview').click()`);
    await wait(`!!document.querySelector('.po.is-editing .cm-editor')`);
    await evaluate(`(async()=>{const {EditorView}=await import('@codemirror/view');const view=EditorView.findFromDOM(document.querySelector('#groups .po .cm-editor'));view.dispatch({changes:{from:0,to:view.state.doc.length,insert:${JSON.stringify('# Research collective\n\nTurn shared study into a clear, well-supported report.')}}});[...document.querySelectorAll('#groups .po button')].find(b=>b.textContent==='Save').click()})()`);
    await wait(`!document.querySelector('.po.is-editing') && document.querySelector('.po').textContent.includes('well-supported report')`);
    assert.match((await evaluate(`integra.collab.groups()`)).groups[0].home.overview, /well-supported report/);
    await fs.writeFile(path.join(cache, 'groups-home-smoke.png'), (await win.webContents.capturePage()).toPNG());
    assert.deepEqual(errors, []);
    console.log('Group smoke passed: real group creation/membership, home navigation, Markdown Overview editing, shared board creation, assignments, explicit phases and renderer IPC.');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    win?.destroy(); for (const fn of cleanup.reverse()) await fn();
    if (fixture) await fs.rm(fixture, { force: true });
    await fs.rm(app.getPath('userData'), { recursive: true, force: true }); app.exit(process.exitCode || 0);
  }
});
