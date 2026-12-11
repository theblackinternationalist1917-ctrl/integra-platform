'use strict';
// Real renderer + production IPC: a comment is written from a selection, a second member answers it,
// and the thread shows each person under the name their own device signed.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { setup, until } = require('../test/workflowSupport');
const { registerCommentsIpc } = require('../src/main/collabCommentsIpc');
const nc = require('../src/main/collab/noteComments');
const cleanup = []; let win, fixture;
app.setPath('userData', path.join(os.tmpdir(), `integra-comments-smoke-${process.pid}`));
const resource = p => pathToFileURL(path.join(__dirname, '../src/renderer', p)).href;
const NOTE = 'Minutes of the committee.\n\nThe treasurer reported that dues are up twelve percent, and the hall is booked for June.\n\nNext meeting in May.';
app.whenReady().then(async () => {
  try {
    const { a, members: [, b] } = await setup({ after: fn => cleanup.push(fn) }, 1);
    const file = crypto.randomBytes(16).toString('hex');
    const wire = registerCommentsIpc({ ipcMain, current: async () => ({ id: a.id, shared: a }), getWindow: () => win, showing: () => true, service: { registry: { read: async () => ({ alias: 'Admin' }) } } });
    wire(a);
    const cache = path.join(__dirname, '../node_modules/.cache'); await fs.mkdir(cache, { recursive: true });
    fixture = path.join(cache, 'comments-smoke.html');
    const html = await fs.readFile(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
    const importMap = html.match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
    const css = [...html.matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m => `<link rel="stylesheet" href="${resource(m[1])}">`).join('');
    await fs.writeFile(fixture, `<!doctype html><html><head><base href="${resource('index.html')}">${importMap}${css}<style>body{margin:0;background:var(--bg);color:var(--text)} #page{width:620px;margin:60px auto;font:16px/1.6 var(--font-prose)} .editor-head{display:flex;justify-content:flex-end;padding:8px 16px}</style></head><body><div class="editor-head"><span class="note-people" id="note-people"></span></div><div id="page"></div></body></html>`);
    win = new BrowserWindow({ show: false, width: 1000, height: 640, webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(__dirname, '../src/main/preload.js') } });
    const errors = [];
    win.webContents.on('console-message', event => { if (event.level === 'error') { errors.push(event.message); console.error(event.message); } });
    await win.loadFile(fixture);
    const evaluate = async code => {
      const value = await win.webContents.executeJavaScript(`(async()=>{try{return await (0,eval)(${JSON.stringify(code)})}catch(e){return {__smokeError:e.stack}}})()`, true);
      if (value?.__smokeError) throw new Error(`${code.slice(0, 160)} :: ${value.__smokeError}`); return value;
    };
    const wait = code => until(() => evaluate(code));
    await evaluate(`(async()=>{
      const Y = await import('yjs'), {EditorView} = await import('@codemirror/view'), {EditorState} = await import('@codemirror/state');
      const {noteComments} = await import(${JSON.stringify(resource('js/commentsView.js'))}), {commentMarks} = await import(${JSON.stringify(resource('js/commentsMarks.js'))});
      const ydoc = new Y.Doc(), ytext = ydoc.getText('body'); ytext.insert(0, ${JSON.stringify(NOTE)});
      const editor = { session: { docId: ${JSON.stringify(file)}, ytext } };
      editor.comments = noteComments({ api: window.integra, editor, setStatus: t => { window.status = t; }, head: document.getElementById('note-people') });
      window.view = new EditorView({ parent: document.getElementById('page'), state: EditorState.create({ doc: ytext.toString(), extensions: [EditorView.lineWrapping, commentMarks(editor.comments)] }) });
    })()`);
    // Select a phrase: the Comment button follows it.
    const from = NOTE.indexOf('dues are up twelve percent');
    await evaluate(`view.dispatch({selection:{anchor:${from},head:${from + 'dues are up twelve percent'.length}}})`);
    await wait(`!document.querySelector('.cmt-add').hidden`);
    await evaluate(`document.querySelector('.cmt-add').click()`);
    await wait(`!document.querySelector('.cmt-card').hidden && !!document.querySelector('.cmt-input')`);
    assert.match(await evaluate(`document.querySelector('.cmt-quote').textContent`), /dues are up twelve percent/);
    await evaluate(`(()=>{const i=document.querySelector('.cmt-input');i.value='Is twelve the right figure?';i.dispatchEvent(new Event('input'));document.querySelector('.cmt-send').click()})()`);
    await wait(`!!document.querySelector('.cm-note-comment') && document.querySelector('.cmt-card .cmt-text')?.textContent==='Is twelve the right figure?'`);
    assert.equal(await evaluate(`document.querySelector('.cm-note-comment').textContent`), 'dues are up twelve percent');
    assert.equal(await evaluate(`document.querySelector('.cmt-name').textContent`), 'You');
    // Another member answers; the nudge brings it in, under the name their device signed.
    const [thread] = nc.readComments(a.docs.index, a.id, file);
    await until(() => nc.readComments(b.docs.index, a.id, file).length === 1);
    nc.writeReply(b.docs.index, a.id, b.device, { id: crypto.randomBytes(16).toString('hex'), file, to: thread.id, text: 'Yes — see the treasurer\'s report.', by: 'Someone else' });
    await wait(`document.querySelectorAll('.cmt-msg').length===2`);
    assert.equal(await evaluate(`document.querySelectorAll('.cmt-name')[1].textContent`), 'Member 1');
    await win.webContents.executeJavaScript('document.fonts.ready');
    await fs.writeFile(path.join(cache, 'comments-smoke-thread.png'), (await win.webContents.capturePage()).toPNG());
    // Resolve it: the passage stops being marked, and the list still holds it.
    await evaluate(`[...document.querySelectorAll('.cmt-top button')].find(b=>b.textContent==='Resolve').click()`);
    await wait(`!document.querySelector('.cm-note-comment') && document.querySelector('.cmt-state')?.textContent==='Resolved'`);
    await evaluate(`document.querySelector('.note-comments').click()`);
    await wait(`document.querySelectorAll('.cmt-row').length===1 && document.querySelector('.cmt-row').classList.contains('is-resolved')`);
    await new Promise(r => setTimeout(r, 300));
    await fs.writeFile(path.join(cache, 'comments-smoke-list.png'), (await win.webContents.capturePage()).toPNG());
    assert.deepEqual(errors, []);
    console.log('Comments smoke passed: selection button, comment, member reply under their own name, resolve, and the note\'s list.');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally {
    win?.destroy(); for (const fn of cleanup.reverse()) await fn();
    if (fixture) await fs.rm(fixture, { force: true });
    await fs.rm(app.getPath('userData'), { recursive: true, force: true }); app.exit(process.exitCode || 0);
  }
});
