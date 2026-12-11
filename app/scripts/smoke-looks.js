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
  await fs.writeFile(path.join(vault, 'Purpose.md'), '# Sources\n\nEvery inquiry begins with a question that is smaller than it looks.\n\n- Read the primary text before any commentary on it.\n- Keep a note of where each claim came from.\n\n## Drafting\n\nA first draft is for finding out what you think; a second is for saying it.\n\n> What is written without effort is in general read without pleasure.');
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(require('electron'), ['.', '--use-mock-keychain', '--vault', vault,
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
    await until(`!!document.querySelector('.row[data-path="Purpose.md"]')`);
    await run(`document.querySelector('.row[data-path="Purpose.md"]').click()`);
    await until(`!document.getElementById('general-pin').disabled && document.getElementById('statusbar').checkVisibility()`);
    const titlebarButtons = ['toggle-goals', 'toggle-curriculum', 'toggle-atlas', 'toggle-news', 'toggle-browser'];
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.titlebar .goals-toggle')].map(button => button.id)`), titlebarButtons);
    for (const id of titlebarButtons) {
      await run(`document.getElementById('${id}').click()`);
      await until(`document.getElementById('${id}').getAttribute('aria-pressed') === 'true'`);
      await run(`document.getElementById('${id}').click()`);
      await until(`document.getElementById('${id}').getAttribute('aria-pressed') === 'false'`);
    }
    await run(`document.getElementById('panel-left').dataset.open='true';document.getElementById('panel-right').dataset.open='true';document.documentElement.dataset.motion='off';window.looks=await import('./js/looks.js')`);
    const apply = async (theme='', dark=false, layout='') => {
      await run(`(await import('./js/looks.js')).applyLook({theme:${JSON.stringify(theme)},palette:${dark ? "'dark'" : "null"},layout:${JSON.stringify(layout)}})`);
      await pause(150);
    };
    const shot = async (name, clip=null) => {
      await pause(150); const image=await command('Page.captureScreenshot',{format:'png',...(clip?{clip}: {})});
      const file=path.join(root,'build/looks',name+'.png'); await fs.mkdir(path.dirname(file),{recursive:true}); await fs.writeFile(file,Buffer.from(image.data,'base64'));
    };
    const geometry = () => evaluate(`(() => {
      const box=id=>{const r=document.getElementById(id).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}};
      return {files:box('panel-left'),center:document.querySelector('.center').getBoundingClientRect().toJSON(),assistant:box('panel-right'),row:document.querySelector('.body-row').getBoundingClientRect().toJSON()};
    })()`);
    for (const theme of ['', 'graphite', 'parchment', 'daylight', 'oxblood']) for (const dark of [false,true]) {
      await apply(theme,dark);
      const colors=await evaluate(`(() => {const css=s=>getComputedStyle(document.querySelector(s));return {side:css('#panel-left').backgroundColor,page:css('#editor-host').backgroundColor,footer:css('#statusbar').backgroundColor,mark:css('#general-pin').color,heading:css('#panel-left').getPropertyValue('--heading').trim(),mode:document.documentElement.dataset.palette||''}})()`);
      assert.equal(colors.mode,dark?'dark':'');
      assert.notEqual(colors.page,colors.side,`${theme||'classic'} has separate page and panel surfaces`);
      if(['oxblood','graphite'].includes(theme)) {
        assert.equal(colors.footer,'rgb(5, 5, 6)'); assert.equal(colors.mark,'rgb(162, 162, 169)');
        const footer=await evaluate(`(()=>{const r=document.getElementById('statusbar').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`);
        if(!dark) await shot(theme+'-footer-unpinned',footer);
        await run(`document.getElementById('general-pin').click()`);
        await until(`document.getElementById('general-pin').getAttribute('aria-pressed')==='true'`);
        await pause(100);
        assert.equal(await evaluate(`getComputedStyle(document.getElementById('general-pin')).color`),'rgb(244, 244, 242)');
        if(!dark) { await shot(theme+'-pinned'); await shot(theme+'-footer-pinned',footer); }
        await run(`document.getElementById('general-pin').click()`);
        await until(`document.getElementById('general-pin').getAttribute('aria-pressed')==='false'`);
      }
      await shot((theme?'t-'+theme:'classic')+(dark?'-dark':''));
    }
    for(const layout of ['', 'mirrored', 'floating', 'studio']) {
      await apply('oxblood',false,layout);
      let g=await geometry();
      assert.ok(g.center.width>200 && g.center.height>100,layout+' leaves room for the note');
      if(layout==='mirrored') assert.ok(g.assistant.right<=g.center.x+1 && g.center.right<=g.files.x+1);
      else if(layout!=='studio') assert.ok(g.files.right<=g.center.x+1 && g.center.right<=g.assistant.x+1);
      assert.ok(await evaluate(`Math.abs(document.getElementById('panes').getBoundingClientRect().width-document.querySelector('.center').clientWidth)<3`),layout+' note fills its pane after a layout change');
      await shot(layout?'l-'+layout:'l-classic');
      if(layout==='mirrored') {
        const before=await evaluate(`document.getElementById('panel-left').getBoundingClientRect().width`);
        await run(`(()=>{const h=document.getElementById('resize-left');h.dispatchEvent(new MouseEvent('mousedown',{clientX:300,clientY:400,bubbles:true,cancelable:true}));window.dispatchEvent(new MouseEvent('mousemove',{clientX:260}));window.dispatchEvent(new MouseEvent('mouseup'))})()`);
        await pause(100);
        assert.ok(await evaluate(`document.getElementById('panel-left').getBoundingClientRect().width`)>before+30,'mirrored divider grows the correct direction');
      }
      if(layout==='studio') {
        const width=g.center.width;
        assert.ok(await evaluate(`document.getElementById('toggle-community').hidden && !document.getElementById('studio-community')`),'Community has one entry through Networks');
        assert.equal(await evaluate(`document.querySelectorAll('.studio-rail .logo').length`),0,'the rail has no duplicate logo');
        await run(`document.getElementById('studio-search').click()`);
        assert.ok(await evaluate(`document.activeElement.matches('.vsearch input')`),'Search opens and focuses the drawer immediately');
        await run(`document.getElementById('tree-search').click();document.getElementById('studio-files').click()`);

        assert.ok(await evaluate(`document.getElementById('panel-left').inert && document.getElementById('panel-right').inert`),'Studio starts with accessible closed drawers');
        await run(`document.getElementById('studio-files').click()`);await pause(100);
        assert.equal(await evaluate(`document.getElementById('studio-files').getAttribute('aria-expanded')`),'true');
        assert.equal((await geometry()).center.width,width,'Files never narrows the writing surface');
        await run(`document.getElementById('studio-assistant').click()`);await pause(100);
        assert.equal(await evaluate(`document.getElementById('panel-left').dataset.open`),'false','one Studio drawer opens at a time');
        assert.equal((await geometry()).center.width,width,'Assistant never narrows the writing surface');
        for(const [id,page] of [['notes','notes'],['path','path'],['learn','learn'],['schedule','schedule'],['history','history']]) {
          await run(`document.getElementById('studio-${id}').click()`);
          await until(`document.getElementById('panel-right').dataset.page==='${page}' && document.getElementById('studio-${id}').getAttribute('aria-pressed')==='true'`);
          assert.equal((await geometry()).center.width,width,'Assistant pages do not resize the note');
        }
        await shot('l-studio-pages');
        await command('Emulation.setDeviceMetricsOverride',{width:1100,height:460,deviceScaleFactor:1,mobile:false});
        await pause(150);
        assert.ok(await evaluate(`!document.getElementById('studio-more').hidden`),'short windows offer overflow pages');
        await run(`document.getElementById('studio-more').click()`);
        assert.ok(await evaluate(`document.querySelector('.ex-menu').textContent.includes('Activity history')`),'overflow keeps the tucked pages accessible');
        await run(`[...document.querySelectorAll('.ex-menu button')].find(b=>b.textContent.includes('Activity history')).click()`);
        await until(`document.getElementById('panel-right').dataset.page==='history'`);
        assert.ok(await evaluate(`document.querySelector('.studio-rail').scrollHeight<=document.querySelector('.studio-rail').clientHeight+1`),'rail fits without scrolling '+await evaluate(`JSON.stringify({height:document.querySelector('.studio-rail').clientHeight,scroll:document.querySelector('.studio-rail').scrollHeight,children:[...document.querySelector('.studio-rail').children].map(n=>({id:n.id,h:n.getBoundingClientRect().height,hidden:n.hidden}))})`));
        await shot('l-studio-compact');
        await command('Emulation.clearDeviceMetricsOverride');
        await pause(100);
        await run(`document.getElementById('studio-conversation').click()`);
        await until(`!document.getElementById('panel-right').dataset.page`);
        assert.ok(await evaluate(`!!document.querySelector('#studio-assistant .studio-status')`),'assistant status is mirrored on the rail');

        await run(`document.getElementById('studio-assistant').click();document.getElementById('studio-assistant').click()`);
        await until(`!document.getElementById('panel-right').dataset.page`);
        await shot('l-studio-assistant');
        await run(`document.getElementById('editor-host').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);await pause(100);
        assert.equal(await evaluate(`document.getElementById('panel-right').dataset.open`),'false','returning to the page dismisses its drawer');
      }
      await run(`if(document.getElementById('assistant-expand').getAttribute('aria-pressed')==='true')document.getElementById('assistant-expand').click()`);
      await pause(100);
      await run(`document.getElementById('assistant-expand').click()`);
      await pause(100);g=await geometry();
      assert.ok(g.center.width>=180 && g.assistant.width>=200,'expanded '+layout+' stays usable');
      await run(`document.getElementById('assistant-expand').click()`);
      await run(`document.getElementById('panel-right').dataset.open='false'`);await pause(100);
      g=await geometry(); assert.ok(layout==='studio' ? await evaluate(`getComputedStyle(document.getElementById('panel-right')).visibility==='hidden'`) : g.assistant.height<=1 || g.assistant.width<=1,layout+' collapses the assistant');
      await run(`document.getElementById('panel-right').dataset.open='true'`);
    }
    await require('./panel-motion-checks')({ apply, run, evaluate, pause });
    await apply('oxblood',false);
    await run(`document.documentElement.dataset.motion='full';document.getElementById('panel-left').dataset.open='false'`);
    assert.ok(await evaluate(`Math.max(...getComputedStyle(document.getElementById('panel-left')).transitionDuration.split(',').map(v=>parseFloat(v)))<=0.18`),'panel transitions finish within 180ms');
    await pause(260);
    await run(`document.documentElement.dataset.motion='off'`);
    await run(`await window.integra.prefs.set({theme:'oxblood',palette:null,layout:'mirrored',density:'compact'})`);
    await command('Page.reload');
    await until(`!!document.querySelector('#editor-host .cm-editor') && document.documentElement.dataset.theme==='oxblood' && document.documentElement.dataset.layout==='mirrored' && document.documentElement.dataset.density==='compact'`);
    await apply('oxblood',false);
    await run(`document.documentElement.dataset.motion='off';document.getElementById('settings').click()`);
    await until(`!!document.querySelector('.settings-dialog[open]')`);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.settings-menu > button strong')].map(n=>n.textContent)`), ['Workspace','AI','Editor','Appearance','Updates']);
    await shot('settings-menu');
    await run(`document.querySelector('[data-section="assistant"]').click()`);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.settings-menu > button')].map(n=>n.dataset.section)`), ['ai','roles','systemOne','skills','memory']);
    await shot('settings-ai');
    await run(`document.querySelector('[data-section="ai"]').click()`);
    await until(`!!document.querySelector('.assistant-settings')`);
    await run(`document.querySelector('.settings-head .settings-icon').click()`);
    assert.equal(await evaluate(`document.querySelector('.settings-head h3').textContent`),'AI','Back returns to AI category');
    await run(`document.querySelector('.settings-head .settings-icon').click()`);
    await run(`document.querySelector('.settings-dialog [data-section="appearance"]').click()`);
    await until(`document.querySelectorAll('.theme-choice').length===(await import('./js/looks.js')).THEMES.length+(await import('./js/looks.js')).LAYOUTS.length`);
    await shot('settings');
    await run(`document.querySelector('.layout-swatch').scrollIntoView({block:'center'})`);
    await shot('settings-layout');
    // The saved appearance updates an already open Networks window after persistence.
    await run(`document.querySelector('.settings-close').click();await window.integra.networks.open()`);
    const mainSocket=socket;
    let networkTarget;
    for(let i=0;i<100;i++) { networkTarget=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p=>p.url.endsWith('networks.html')); if(networkTarget) break; await pause(50); }
    assert.ok(networkTarget);
    const networkSocket=new WebSocket(networkTarget.webSocketDebuggerUrl);await new Promise(resolve=>networkSocket.addEventListener('open',resolve,{once:true}));
    networkSocket.addEventListener('message',event=>{const m=JSON.parse(event.data),pending=requests.get(m.id);if(pending){requests.delete(m.id);m.error?pending.reject(new Error(m.error.message)):pending.resolve(m.result);}});
    socket=networkSocket;await until(`!!document.querySelector('.networks')`);socket=mainSocket;
    await run(`await (await import('./js/looks.js')).setTheme('parchment',window.integra.prefs);await (await import('./js/looks.js')).setMode(true,window.integra.prefs)`);
    socket=networkSocket;
    await until(`document.documentElement.dataset.theme==='parchment' && document.documentElement.dataset.palette==='dark'`);
    await shot('networks-parchment-dark');
    networkSocket.close();socket=mainSocket;
    assert.deepEqual(errors,[]);console.log('Looks smoke passed: five themes in both modes, Graphite/Oxblood footer pin states, four layouts and resizing, expand/collapse, reload persistence, settings and live Networks appearance. Screenshots: build/looks');
  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
