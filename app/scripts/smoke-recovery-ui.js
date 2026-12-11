'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const scratch = path.join(os.tmpdir(), `integra-recovery-ui-${process.pid}`);
app.setPath('userData', scratch);
app.whenReady().then(async () => {
  let win;
  try {
    const base = path.resolve(__dirname, '../src/renderer'), url = file => pathToFileURL(path.join(base, file)).href;
    const cache = path.resolve(__dirname, '../node_modules/.cache'); await fs.mkdir(cache, { recursive: true });
    const fixture = path.join(scratch, 'fixture.html'); await fs.mkdir(scratch, { recursive: true });
    let html = await fs.readFile(path.join(base, 'index.html'), 'utf8');
    html = html.replace(/<script\b[^>]*type="module"[^>]*>[\s\S]*?<\/script>/g, '');
    html = html.replace('<head>', `<head><base href="${url('index.html')}">`);
    await fs.writeFile(fixture, html);
    win = new BrowserWindow({ show: false, width: 1200, height: 780, webPreferences: { sandbox: true, contextIsolation: true } });
    const errors = []; win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(fixture);
    await win.webContents.executeJavaScript(`(async()=>{
      const {recoveryView}=await import(${JSON.stringify(url('js/recoveryView.js'))});
      window.opened=[]; window.listeners=[]; window.confirm=()=>true;
      const api={vault:{recent:async()=>['/fixture/A','/fixture/B'],open:async p=>{opened.push(p);return p},pick:async()=>'/fixture/C'},collab:{recoveryState:async()=>({canChoose:true,incident:{id:'incident',state:'open'},policies:[{id:'policy',checkpoint:'abcdef123456789',notes:2,generation:1,author:'creator123456789'}],candidates:[],reasons:[]}),recoveryInspect:async()=>({noteCount:2,chat:3,comments:1,boards:1,notes:[{path:'Plan.md',text:'Preserved words'}]}),recoveryChoose:async()=>true,resync:async()=>true,state:async()=>{}}};
      window.ui=recoveryView({api,editor:{setWritable(){}},setStatus(){}});
      window.blocked={open:true,root:'/fixture/A',vault:{id:'a'.repeat(32),recovery:{blocked:true,canRepair:true,reason:'needs recovery'}}};
      ui.sync(blocked);
      window.addEventListener('integra:vault-opened',e=>listeners.push(e.detail));
    })()`);
    await new Promise(r => setTimeout(r, 150));
    const geometry = await win.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.recovery-surface').getBoundingClientRect();return {width:r.width,height:r.height,appInert:document.getElementById('app').inert,select:document.querySelector('.recovery-vault-switcher select').options.length,title:document.querySelector('.recovery-surface h1').textContent}})()`);
    assert.equal(geometry.width, 1200); assert.equal(geometry.height, await win.webContents.executeJavaScript('innerHeight')); assert.equal(geometry.appInert, true); assert.ok(geometry.select >= 2);
    await win.webContents.executeJavaScript(`document.querySelector('.recovery-actions button:last-child').click()`);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(await win.webContents.executeJavaScript(`document.querySelectorAll('.recovery-copy').length`), 1);
    await win.webContents.executeJavaScript(`document.querySelector('.recovery-copy button').click()`);
    await new Promise(r => setTimeout(r, 100));
    assert.match(await win.webContents.executeJavaScript(`document.querySelector('.recovery-preview').textContent`), /Preserved words/);
    await fs.writeFile(path.join(cache, 'recovery-fullscreen.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`(()=>{const s=document.querySelector('.recovery-vault-switcher select');s.value='/fixture/B';s.dispatchEvent(new Event('change'))})()`);
    await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(await win.webContents.executeJavaScript('opened'), ['/fixture/B']);
    assert.deepEqual(await win.webContents.executeJavaScript('listeners'), ['/fixture/B']);
    await win.webContents.executeJavaScript(`ui.sync({open:true,root:'/fixture/B',vault:null})`);
    assert.equal(await win.webContents.executeJavaScript(`document.getElementById('app').inert`), false);
    assert.deepEqual(errors, []);
    console.log('Recovery UI passed: full-screen gate, custom switcher, checkpoint preview, navigation and access restoration.');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { win?.destroy(); await fs.rm(scratch, { recursive: true, force: true }); app.exit(process.exitCode || 0); }
});
