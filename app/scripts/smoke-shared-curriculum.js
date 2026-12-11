'use strict';
// A course shared with a group: real renderer, production curricula and board IPC, isolated authenticated peers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { setup, person, until, declare } = require('../test/workflowSupport');
const groups = require('../src/main/collab/groups');
const { registerBoards } = require('../src/main/boards/register');
const { registerCurricula } = require('../src/main/curricula/register');
const { CourseStore } = require('../src/main/goals/courses');
const { GoalStore } = require('../src/main/goals/store');
const { Vault } = require('../src/main/vault');
const cleanup = []; let win, fixture;
app.setPath('userData', path.join(os.tmpdir(), `integra-shared-curriculum-smoke-${process.pid}`));
const resource = p => pathToFileURL(path.join(__dirname, '../src/renderer', p)).href;
app.whenReady().then(async () => {
  try {
    const { a, members: [, b, c] } = await setup({ after: fn => cleanup.push(fn) }, 2);
    const vault = new Vault(); await vault.open(a.root); cleanup.push(() => vault.close());
    const workflows = { current: async () => a.workflows };
    const courses = new CourseStore(path.join(a.dataDir, 'courses-smoke'));
    const sample = await courses.add(JSON.parse(await fs.readFile(path.join(__dirname, '../src/main/goals/sampleCourse.json'), 'utf8')));
    registerBoards({ ipcMain, hostCalls: {}, getWindow: () => win, vault, workflows, goals: new GoalStore(path.join(a.dataDir, 'goals-smoke')),
      pins: { general: async () => ({ pins: [], canPin: true }) }, dataDir: a.dataDir });
    registerCurricula({ ipcMain, workflows, courses, vault, dataDir: a.dataDir });
    ipcMain.handle('courses:list', () => courses.list());
    ipcMain.handle('courses:open', (_e, id) => courses.open(String(id)));
    const group = groups.saveGroup(a.docs.index, { name: 'Study circle', people: ['creator', person(b), person(c)], device: a.device, members: a.roster.list(), isAdmin: d => a.permissions.isAdmin(d) });
    await until(() => groups.readGroups(b.docs.index).length === 1 && groups.readGroups(c.docs.index).length === 1);

    const cache = path.join(__dirname, '../node_modules/.cache'); await fs.mkdir(cache, { recursive: true });
    fixture = path.join(cache, 'shared-curriculum-smoke.html');
    const html = await fs.readFile(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
    const importMap = html.match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
    const css = [...html.matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m => `<link rel="stylesheet" href="${resource(m[1])}">`).join('');
    await fs.writeFile(fixture, `<!doctype html><html><head><base href="${resource('index.html')}">${importMap}${css}<style>body{margin:0} .goals{height:100vh}</style></head><body><section class="goals curriculum"></section></body></html>`);
    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(__dirname, '../src/main/preload.js') } });
    const errors = [];
    win.webContents.on('console-message', event => { if (event.level === 'error') { errors.push(event.message); console.error(event.message); } });
    await win.loadFile(fixture);
    const evaluate = async code => {
      const value = await win.webContents.executeJavaScript(`(async()=>{try{return await (0,eval)(${JSON.stringify(code)})}catch(e){return {__smokeError:e.stack}}})()`, true);
      if (value?.__smokeError) throw new Error(`${code.slice(0, 160)} :: ${value.__smokeError}`); return value;
    };
    const wait = code => until(() => evaluate(code));
    const page = `document.querySelector('.curriculum')`;
    await evaluate(`(async()=>{
      const {curriculumView}=await import(${JSON.stringify(resource('js/curriculumView.js'))});
      window.view=curriculumView(document.querySelector('.curriculum'),{api:window.integra,getFiles:()=>[],pushEscape:()=>()=>{},openSettings:()=>{}});
      await view.load();
    })()`);
    await wait(`!!${page}.querySelector('.cs-card')`);
    // An administrator shares their approved course with the group, from the card's menu.
    await evaluate(`${page}.querySelector('.cs-card').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:200}))`);
    await wait(`[...document.querySelectorAll('.ex-menu *')].some(e=>e.textContent==='Share with the vault…')`);
    await evaluate(`[...document.querySelectorAll('.ex-menu *')].filter(e=>e.textContent==='Share with the vault…').at(-1).click()`);
    await wait(`!!document.querySelector('dialog[open] select')`);
    await evaluate(`(()=>{const s=document.querySelector('dialog[open] select');s.value=${JSON.stringify(group)};[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='Share course').click()})()`);
    await wait(`!document.querySelector('dialog[open]') && !${page}.querySelector('.ch-host').hidden && document.querySelectorAll('.ch-mark').length===8`);
    assert.match(await evaluate(`${page}.querySelector('.ch-kicker').textContent`), /^Fixed · Study circle/);
    assert.equal(await evaluate(`${page}.querySelectorAll('.ch-item.is-locked').length`), 0, 'nothing is locked: members may study ahead');
    const workflow = await evaluate(`view.current.shared.workflow`);
    await until(() => b.workflows.content(workflow) && c.workflows.content(workflow));
    // The administrator, also a member, marks their own part of unit 1.
    const unit = (await courses.course(sample.id)).units[0].items.map(i => i.id);
    for (let n = 0; n < unit.length; n++) {
      await wait(`!${page}.querySelectorAll('.ch-mark')[${n}].disabled`);
      await evaluate(`${page}.querySelectorAll('.ch-mark')[${n}].click()`);
      await wait(`${page}.querySelectorAll('.ch-mark')[${n}].classList.contains('is-on')`);
    }
    assert.equal(await evaluate(`${page}.querySelector('.ch-group').textContent`), 'Group in progress');
    // The others declare theirs on their own devices; the group cue arrives.
    for (const s of [b, c]) {
      await s.workflows.prepareCredentials(workflow);
      await until(async () => (await s.workflows.inspect(workflow)).private.responsibilities.filter(r => unit.includes(r.item)).every(r => r.provisioning === 'ready'));
      for (const item of unit) await declare(s, workflow, 'complete', item);
    }
    await until(async () => { await evaluate(`view.changed()`); return evaluate(`${page}.querySelector('.ch-group')?.textContent==='Group complete'`); });
    assert.equal(await evaluate(`${page}.querySelectorAll('.ch-item-row.is-group-done').length`), unit.length);
    await win.webContents.executeJavaScript('document.fonts.ready');
    await fs.writeFile(path.join(cache, 'shared-curriculum-course.png'), (await win.webContents.capturePage()).toPNG());
    await evaluate(`view.back()`);
    await wait(`[...${page}.querySelectorAll('.gh-heading')].some(h=>h.textContent==='Shared with you')`);
    await fs.writeFile(path.join(cache, 'shared-curriculum-library.png'), (await win.webContents.capturePage()).toPNG());
    assert.deepEqual(errors, []);
    console.log('Shared curriculum smoke passed: publish to a group from the library, keys withheld, study ahead, own declarations, group cue from peers.');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    win?.destroy(); for (const fn of cleanup.reverse()) await fn();
    if (fixture) await fs.rm(fixture, { force: true });
    await fs.rm(app.getPath('userData'), { recursive: true, force: true }); app.exit(process.exitCode || 0);
  }
});
