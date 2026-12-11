'use strict';
// Dynamic study in the real renderer through production IPC, with a scripted engine standing in for a model.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { registerCurricula } = require('../src/main/curricula/register');
const { CourseStore } = require('../src/main/goals/courses');
let win, fixture;
const scratch = path.join(os.tmpdir(), `integra-dynamic-smoke-${process.pid}`);
app.setPath('userData', path.join(scratch, 'profile'));
const resource = p => pathToFileURL(path.join(__dirname, '../src/renderer', p)).href;
const until = async (check, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { if (await check()) return; await new Promise(r => setTimeout(r, 60)); } throw new Error('Timed out'); };
app.whenReady().then(async () => {
  try {
    const courses = new CourseStore(path.join(scratch, 'courses'));
    const course = JSON.parse(await fs.readFile(path.join(__dirname, '../src/main/goals/sampleCourse.json'), 'utf8'));
    course.id = 'dynamic-ratios'; course.mode = 'dynamic';
    course.units[1].items = [
      { kind: 'lesson', approach: 'dynamic', title: 'Stocks and flows', minutes: 10, aim: 'Track an amount as it flows in and out',
        ideas: [{ id: 'i1', text: 'An **inflow** adds to the stock.', example: 'A tank holding 10 L gains 5 L: it holds 15 L.' }, { id: 'i2', text: 'An **outflow** takes away from it.' }],
        checks: [{ type: 'numeric', prompt: 'A tank holds 10 L and gains 5 L. How much now?', answer: 15, unit: 'L', idea: 'i1' },
          { type: 'choice', prompt: 'What does an inflow do to a stock?', choices: ['Adds to it', 'Takes from it', 'Nothing'], answer: 0, idea: 'i1' },
          { type: 'numeric', prompt: 'A tank holds 10 L and loses 4 L. How much now?', answer: 6, unit: 'L', idea: 'i2' }],
        misconceptions: ['Treating a flow as if it were the stock.'] },
      { kind: 'practice', approach: 'dynamic', title: 'Practice: stocks and flows', aim: 'Use stocks and flows', count: 2,
        bank: [{ type: 'numeric', prompt: 'Start 2, add 3, remove 1. How much?', answer: 4 }, { type: 'numeric', prompt: 'Start 5, add 5. How much?', answer: 10 },
          { type: 'numeric', prompt: 'Start 9, remove 2. How much?', answer: 7 }],
        written: [{ prompt: 'Explain the difference between a stock and a flow.', rubric: 'A stock is an amount at a time; a flow changes it over time.', answer: 'A stock is how much there is; a flow is how fast it changes.' }] }];
    await courses.add(course);
    const engine = { async request(op, msg) {
      if (op === 'courses.capabilities') return { learning: 1, dynamic: 1 };
      if (op === 'learning.turn') return { text: { teach: 'Picture the tank: whatever flows **in** is added to what is already there.', repair: 'Start from what is in the tank, then add what arrives.',
        answer: 'Yes — a balance is an amount at one moment.', wrap: 'Stocks are amounts; flows change them.' }[msg.move] };
      if (op === 'learning.hint') return { text: 'Start from what the tank already holds.' };
      if (op === 'learning.assess') return { verdict: 'partly', sure: true, feedback: 'You describe a stock clearly. Add what a flow does to it.', missing: ['what a flow does'] };
      throw new Error('unexpected ' + op);
    } };
    registerCurricula({ ipcMain, workflows: { current: async () => ({ shared: { local: true } }) }, courses, vault: { isOpen: false }, dataDir: scratch, engine,
      available: async () => ({ ok: true, model: 'Scripted tutor' }) });
    for (const [name, fn] of Object.entries({ list: () => courses.list(), open: id => courses.open(String(id)), full: id => courses.full(String(id)),
      check: (id, q, r) => courses.check(String(id), String(q), r), step: (id, i, n, d) => courses.step(String(id), String(i), Number(n) || 0, d === true) }))
      ipcMain.handle(`courses:${name}`, (_e, ...args) => fn(...args));
    const cache = path.join(__dirname, '../node_modules/.cache'); await fs.mkdir(cache, { recursive: true });
    fixture = path.join(cache, 'dynamic-smoke.html');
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
    const shot = async name => { await win.webContents.executeJavaScript('document.fonts.ready'); await new Promise(r => setTimeout(r, 700)); await fs.writeFile(path.join(cache, name), (await win.webContents.capturePage()).toPNG()); return path.join(cache, name); };
    await evaluate(`(async()=>{
      const {curriculumView}=await import(${JSON.stringify(resource('js/curriculumView.js'))});
      window.view=curriculumView(document.querySelector('.curriculum'),{api:window.integra,getFiles:()=>[],pushEscape:()=>()=>{},openSettings:()=>{}});
      await view.load(); await view.open('dynamic-ratios');
    })()`);
    // The course page: Dynamic, nothing locked, the quick check offered, your learning shown only to you.
    await wait(`!!${page}.querySelector('.ch-quick') && !!${page}.querySelector('.ch-learning')`);
    assert.match(await evaluate(`${page}.querySelector('.ch-kicker').textContent`), /^Dynamic/);
    assert.equal(await evaluate(`${page}.querySelectorAll('.ch-item.is-locked').length`), 0);
    assert.equal(await evaluate(`[...${page}.querySelectorAll('.ch-item-kind')].filter(k=>k.textContent.includes('taught by AI')).length`), 2);
    const courseShot = await shot('dynamic-course.png');
    await evaluate(`[...${page}.querySelectorAll('.ch-quick button')].find(b=>b.textContent==='Skip').click()`);
    await wait(`!${page}.querySelector('.ch-quick')`);
    // A lesson AI teaches: the first idea's prediction, a hint, an unsure answer, a repair.
    await evaluate(`[...${page}.querySelectorAll('.ch-item')].find(b=>b.textContent.includes('Stocks and flows')).click()`);
    await wait(`!!document.querySelector('.ct-lesson:not([hidden]) .ct-check .cq-input')`);
    await evaluate(`[...document.querySelectorAll('.ct-check .ct-actions button')].find(b=>b.textContent==='Hint').click()`);
    await wait(`[...document.querySelectorAll('.ct-turn.is-hint')].some(t=>t.textContent.includes('Start from what the tank'))`);
    await evaluate(`(()=>{const i=document.querySelector('.ct-check:not(.is-past) .cq-input');i.value='12';i.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('.ct-check:not(.is-past) .ct-actions button')].find(b=>b.textContent==='Check').click()})()`);
    await wait(`[...document.querySelectorAll('.ct-turn.is-teach')].some(t=>t.textContent.includes('Picture the tank'))`);
    assert.match(await evaluate(`document.querySelector('.ct-answer').textContent`), /Not quite.*15/);
    assert.match(await evaluate(`document.querySelector('.ct-turn.is-teach .ct-by').textContent`), /Scripted tutor/);
    await evaluate(`(()=>{const c=document.querySelector('.ct-check:not(.is-past)');c.querySelector('.cq-choice').click();[...c.querySelectorAll('.ct-pill')].find(b=>b.textContent==='Not sure').click();[...c.querySelectorAll('.ct-actions button')].find(b=>b.textContent==='Check').click()})()`);
    await wait(`!!document.querySelector('.ct-turn.is-repair')`);
    assert.match(await evaluate(`document.querySelector('.ct-check:not(.is-past) .cl-check-k').textContent`), /after help/);
    const tutorShot = await shot('dynamic-tutor.png');
    await evaluate(`document.querySelector('.ct-lesson .cl-head .g-btn').click()`);
    // Practice shaped for you: marked by Integra, the written answer read by AI with its doubt shown.
    await evaluate(`[...${page}.querySelectorAll('.ch-item')].find(b=>b.textContent.includes('Practice: stocks')).click()`);
    await wait(`document.querySelectorAll('.ca .ca-q').length===3`);
    await evaluate(`(()=>{const keys={'Start 2, add 3, remove 1. How much?':'4','Start 5, add 5. How much?':'10','Start 9, remove 2. How much?':'7'};
      for(const q of document.querySelectorAll('.ca .ca-q')){const i=q.querySelector('.cq-input');if(i){i.value=keys[q.querySelector('.cq-prompt').textContent.trim()];i.dispatchEvent(new Event('input',{bubbles:true}));}}
      const t=document.querySelector('.ca-text');t.value='A stock is how much there is.';[...document.querySelectorAll('.ca button')].find(b=>b.textContent==='Hand in').click()})()`);
    await wait(`!!document.querySelector('.ca-verdict')`);
    assert.match(await evaluate(`document.querySelector('.ca-score').textContent`), /2 of 2/);
    assert.match(await evaluate(`document.querySelector('.ca-verdict').textContent`), /Partly there/);
    const practiceShot = await shot('dynamic-practice.png');
    await evaluate(`[...document.querySelectorAll('.ca button')].find(b=>b.textContent==='Back to the course').click()`);
    await wait(`[...${page}.querySelectorAll('.ch-state')].some(s=>s.textContent!=='Unassessed')`);
    assert.deepEqual(errors, []);
    console.log(`Dynamic smoke passed: Dynamic course page, quick check skipped, AI-taught lesson with hint, prediction, teaching, unsure answer and repair, shaped practice with a written answer assessed with doubt shown, private states. Screenshots: ${[courseShot, tutorShot, practiceShot].join(', ')}`);
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    win?.destroy();
    if (fixture) await fs.rm(fixture, { force: true });
    await fs.rm(scratch, { recursive: true, force: true }); app.exit(process.exitCode || 0);
  }
});
