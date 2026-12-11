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
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-circuit-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.mkdir(path.join(vault,'Notes/Subfolder'),{recursive:true});await fs.writeFile(path.join(vault,'Notes/Child.md'),'# Child');await fs.writeFile(path.join(vault,'Notes/Subfolder/Nested.md'),'# Nested');
  await fs.writeFile(path.join(vault, 'Purpose.md'), '# Sources\n\nEvery inquiry begins with a question that is smaller than it looks.\n\n- Read the primary text before any commentary on it.\n- Keep a note of where each claim came from.\n\n## Drafting\n\nA first draft is for finding out what you think; a second is for saying it.\n\n> What is written without effort is in general read without pleasure.');
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(require('electron'), ['.', ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), '--vault', vault,
    `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, INTEGRA_ENGINE:process.env.INTEGRA_ENGINE} });
  let socket, sequence = 0; const requests = new Map(), errors = [];
  child.stderr.on("data", bytes => { if (/\[renderer:error\]/.test(bytes.toString())) { errors.push(bytes.toString()); if (process.env.SHOW_ERRORS) console.log(bytes.toString().slice(0, 600)); } });
  child.stdout.resume();
  const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression: `(async()=>{return (${expression})})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression.slice(0, 160)} :: ${result.exceptionDetails.exception?.description?.split('\n')[0] || JSON.stringify(result.exceptionDetails).slice(0, 200)}`); return result.result?.value;
  };
  const run = expression => evaluate(`(async()=>{${expression}})()`);
  const until = async expression => { const start=Date.now();while(Date.now()-start<15000){if(await evaluate(expression))return;await pause(60);}throw new Error(`Timed out: ${expression}`); };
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
    await run(`document.getElementById('panel-left').dataset.open='true';document.getElementById('panel-right').dataset.open='true';document.documentElement.dataset.motion='off';window.looks=await import('./js/looks.js')`);
    const apply = async (theme='', dark=false, layout='') => {
      await run(`const prefs={theme:${JSON.stringify(theme)},palette:${dark ? "'dark'" : "null"},layout:${JSON.stringify(layout)},treeStyle:'circuit'};await window.integra.prefs.set(prefs);(await import('./js/looks.js')).applyLook(prefs)`);
      await pause(150);
    };
    const shot = async (name, clip=null) => {
      await pause(150); const image=await command('Page.captureScreenshot',{format:'png',...(clip?{clip}: {})});
      const file=path.join(process.env.INTEGRA_SMOKE_SCREENSHOTS || path.join(scratch,'screenshots'),name+'.png'); await fs.mkdir(path.dirname(file),{recursive:true}); await fs.writeFile(file,Buffer.from(image.data,'base64'));
    };
    const looks=`(await import('./js/looks.js'))`, bookmarks=`(await import('./js/bookmarks.js'))`;
    await apply('',true);await run(`await ${looks}.setTreeStyle('circuit',window.integra.prefs);await ${bookmarks}.setBookmark('Purpose.md',true);window.bridgeGroup=await ${bookmarks}.editBookmark({op:'newGroup',name:'Research',path:'Purpose.md'})`);
    await until(`!!document.querySelector('.tree .row[data-group]') && !!document.querySelector('.tree .row[data-pinned][data-path="Purpose.md"]')`);
    const check=async()=>{
      await until(`document.documentElement.dataset.treeStyle==='circuit' && document.querySelector('.pin-end')?.getBoundingClientRect().height===24`);
      const g=await evaluate(`(()=>{
        const end=document.querySelector('.tree .pin-end'),previous=end.previousElementSibling,next=end.nextElementSibling;
        const head=document.querySelector('.pin-head'),b=end.getBoundingClientRect(),c=next.getBoundingClientRect();
        const axis=element=>element.querySelector('.circuit-wiring').getBoundingClientRect().left+12;
        return {bridge:end.dataset.circuitBridge,above:previous.getBoundingClientRect().bottom,top:b.top,bottom:b.bottom,below:c.top,
          axis:axis(end),rowAxis:axis(next),headAxis:axis(head),height:b.height,
          guide:[...previous.querySelectorAll('.ct-guide')].some(path=>path.getAttribute('d').includes('M 12 0 V 40'))};
      })()`);
      assert.equal(g.bridge,'true');assert.equal(g.above,g.top);assert.equal(g.bottom,g.below);
      assert.equal(g.axis,g.rowAxis);assert.equal(g.headAxis,g.axis);assert.equal(g.height,24);
      const components=await evaluate(`(()=>{
        const center=el=>{const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}};
        return [...document.querySelectorAll('.tree .row')].map(row=>{
          const svg=row.querySelector('.circuit-wiring'),junction=svg.querySelector('.ct-junction'),arrow=svg.querySelector('.ct-arrow');
          const spans=new Map();let overlap=false;
          for(const path of svg.querySelectorAll('path'))for(const match of path.getAttribute('d').matchAll(/M ([\\d.]+) ([\\d.]+) V ([\\d.]+)/g)){
            const x=Number(match[1]),lo=Number(match[2]),hi=Number(match[3]),prior=spans.get(x)||[];
            if(prior.some(([a,b])=>Math.max(a,lo)<Math.min(b,hi)))overlap=true;
            prior.push([lo,hi]);spans.set(x,prior);
          }
          const label=row.querySelector('.name');
          return {fill:getComputedStyle(junction).fill,wire:getComputedStyle(svg.querySelector('path')).stroke,arrow:arrow&&getComputedStyle(arrow).fill,
            delta:arrow?{x:center(arrow).x-center(junction).x,y:center(arrow).y-center(junction).y}:null,overlap,
            end:svg.getBoundingClientRect().left+Number(svg.getAttribute('width')),
            label:label.getBoundingClientRect().left,labelEdge:label.getBoundingClientRect().left+parseFloat(getComputedStyle(label).borderLeftWidth)};
        });
      })()`);
      for(const c of components){
        assert.equal(c.fill,c.wire,'all nodes match the highlight-box color');assert.equal(c.overlap,false,'vertical traces paint once');
        if(c.arrow){assert.equal(c.arrow,await evaluate(`getComputedStyle(document.querySelector('.tree .row[data-active=true] .name')).color`));assert.ok(Math.abs(c.delta.x)<0.01 && Math.abs(c.delta.y)<0.01,'SVG arrow centered in junction');}
        assert.ok(c.end>=c.label-0.01 && c.end<=c.labelEdge+0.01,'wire meets the title outline: '+JSON.stringify(c));
      }
      const folders=await evaluate(`(()=>{const root=getComputedStyle(document.querySelector('.row[data-path=\"Notes\"] .name')),nested=getComputedStyle(document.querySelector('.row[data-path=\"Notes/Subfolder\"] .name'));return [root.backgroundColor,nested.backgroundColor]})()`);
      assert.equal(folders[0],await evaluate(`getComputedStyle(document.querySelector('.tree .row[data-active=true] .name')).backgroundColor`),'parent folder is filled by default');
      assert.equal(folders[0],folders[1],'subfolders are also filled by default');
      const ends=await evaluate(`[...document.querySelectorAll('.tree .row .name')].map(n=>n.getBoundingClientRect().right)`);
      assert.ok(Math.max(...ends)-Math.min(...ends)<0.02,'title boxes fill the available width to a shared right edge');
      const strokes=await evaluate(`[...document.querySelectorAll('.tree .circuit-wiring path,.tree .circuit-wiring line,.tree .ct-junction')].map(el=>parseFloat(getComputedStyle(el).strokeWidth)*devicePixelRatio)`);
      assert.ok(strokes.every(width=>Math.abs(width-1.5)<0.0001),'all circuit strokes are one and a half physical pixels');
      if(await evaluate(`!document.documentElement.dataset.theme || document.documentElement.dataset.theme==='classic-metallic'`)){
        const selection=await evaluate(`(()=>{const n=document.querySelector('.tree .row[data-active=true] .name'),s=getComputedStyle(n);return [s.backgroundColor,s.color]})()`);assert.deepEqual(selection,['rgb(255, 255, 255)','rgb(0, 0, 0)']);
      }
      const contrast=await evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.tree .row[data-active=true] .name'));const luminance=color=>color.match(/[\\d.]+/g).slice(0,3).map(v=>Number(v)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);const a=luminance(s.backgroundColor),b=luminance(s.color);return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)})()`);
      assert.ok(contrast>=7,'highlight text has strong contrast');
      const wireColors=await evaluate(`[...document.querySelectorAll('.tree .circuit-wiring path')].map(path=>getComputedStyle(path).stroke)`);assert.equal(new Set(wireColors).size,1,'selected and ordinary traces use one highlight-box color');
      assert.equal(wireColors[0],await evaluate(`getComputedStyle(document.querySelector('.tree .row[data-active=true] .name')).backgroundColor`),'wires and nodes match the colored title box');
      assert.equal(await evaluate(`document.querySelectorAll('.tree .ct-core').length`),0,'round nodes have no contrasting centers');
      return g;
    };
    const clip=()=>evaluate(`(()=>{const r=document.getElementById('panel-left').getBoundingClientRect(),last=[...document.querySelectorAll('.tree .row')].at(-1).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:Math.min(r.height,last.bottom-r.top+25),scale:1}})()`);
    await command('DOM.enable');await command('CSS.enable');
    const hover=async(on,box=true,path='Notes/Child.md')=>{
      const selector='.row[data-path='+JSON.stringify(path)+']'+(box?' .name':'');
      // A vault refresh may replace rows between CDP calls; apply the state to the live row.
      for(let attempt=0;attempt<5;attempt++){
        const {root:doc}=await command('DOM.getDocument');
        const {nodeId}=await command('DOM.querySelector',{nodeId:doc.nodeId,selector});
        await command('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:on?['hover']:[]});
        await run('await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        if(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.matches(':hover')`)===on)return;
      }
      throw new Error('Hover state did not reach the current row: '+selector);
    };
    const colors=()=>evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.tree .row[data-active=true] .name'));return [s.backgroundColor,s.color]})()`);
    const themes=await evaluate(`(await import('./js/looks.js')).THEMES.map(t=>t.id)`),familyColors=new Map();
    await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:700,y:50});
    for(const theme of themes)for(const layout of ['', 'mirrored','floating','studio']){
      await apply(theme,true,layout);await run(`await ${looks}.setTreeStyle('circuit',window.integra.prefs);document.getElementById('panel-left').dataset.open='true'`);
      assert.equal((await check()).guide,true,'bookmark ancestor bus continues to divider');
      if(!layout){
        const selected=await colors(),family=theme.replace('-metallic','').replace(/^classic$/,'');
        if(familyColors.has(family))assert.deepEqual(selected,familyColors.get(family),'alloy highlight retains its palette');
        else familyColors.set(family,selected);
        await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:700,y:50});
        await hover(true,false);
        assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('.row[data-path="Notes/Child.md"] .name')).backgroundColor`),selected[0],'empty row space does not highlight the title box');
        await hover(false,false);await hover(true);
        assert.deepEqual(await evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.row[data-path="Notes/Child.md"] .name'));return [s.backgroundColor,s.color]})()`),selected,'hover matches selection');
        await hover(false);
        for(const path of ['Notes','Notes/Subfolder']){
          await hover(true,true,path);
          const folder=await evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.row[data-path='+${JSON.stringify(JSON.stringify(path))}+'] .name'));
            const l=color=>color.match(/[\\d.]+/g).slice(0,3).map(v=>Number(v)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);
            const a=l(s.backgroundColor),b=l(s.color);return {colors:[s.backgroundColor,s.color],contrast:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05),shadow:s.boxShadow,outline:s.outlineStyle}})()`);
          assert.notEqual(folder.colors[0],selected[0],'folder highlight changes its fill');
          assert.ok(folder.contrast>=7,'folder highlight prioritizes legibility');
          assert.equal(folder.shadow,'none');assert.equal(folder.outline,'none');
          if(['oxblood','oxblood-metallic','circuit-noir'].includes(theme))assert.deepEqual(folder.colors,['rgb(255, 255, 255)','rgb(17, 17, 17)']);
          await hover(false,true,path);
        }
        await hover(true);

        if(['','parchment','circuit-noir'].includes(theme))await shot((theme||'classic')+'-highlights',await clip());
        await hover(false);
      }
    }
    assert.equal(new Set([...familyColors.values()].map(JSON.stringify)).size,8,'distinct highlight palettes for eight theme families');
    await apply('',true,'');await run(`await ${looks}.setTreeStyle('circuit',window.integra.prefs)`);

    await shot('classic-bridge',await clip());
    for(const scale of [1,1.25,2]){await command('Emulation.setDeviceMetricsOverride',{width:1280+Math.round(scale*4),height:900,deviceScaleFactor:scale,mobile:false});await until(`Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ct-stroke'))*devicePixelRatio-1.5)<0.0001`);await check();}
    await shot('pixel-aligned',await clip());
    await run(`document.querySelector('.tree .row[data-group]').click()`);await check();await shot('collapsed-bridge',await clip());
    await run(`await ${bookmarks}.editBookmark({op:'ungroup',group:bridgeGroup});await ${bookmarks}.setBookmark('Purpose.md',false)`);
    await until(`!document.querySelector('.tree .row[data-pinned]')`);
    const empty=await evaluate(`(()=>{const h=document.querySelector('.pin-head').getBoundingClientRect(),e=document.querySelector('.pin-end').getBoundingClientRect(),r=document.querySelector('.pin-end').nextElementSibling.getBoundingClientRect();return {head:h.bottom,top:e.top,bottom:e.bottom,next:r.top}})()`);
    assert.equal(empty.head,empty.top);assert.equal(empty.bottom,empty.next);await shot('empty-bookmarks-bridge',await clip());
    await run(`window.unrelatedWire=document.querySelector('#tree [data-path="Notes/Child.md"] .circuit-wiring');
      document.querySelector('#tree [data-path="Notes/Subfolder/Nested.md"]').click()`);
    await until(`document.querySelector('#tree [data-path="Notes/Subfolder/Nested.md"]').dataset.active==='true'`);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#tree [data-circuit-route="true"]')].map(row=>row.dataset.path)`),
      ['Notes', 'Notes/Subfolder', 'Notes/Subfolder/Nested.md']);
    assert.ok(await evaluate(`window.unrelatedWire===document.querySelector('#tree [data-path="Notes/Child.md"] .circuit-wiring')`),
      'opening a note keeps the wiring of unrelated rows');
    await run(`document.querySelector('#tree [data-path="Purpose.md"]').click()`);
    await until(`document.querySelector('#tree [data-path="Purpose.md"]').dataset.active==='true'`);
    await run(`await ${looks}.setTreeStyle('cards',window.integra.prefs)`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.pin-end .circuit-wiring')).display`),'none');
    await require('./tree-motion-check')({evaluate,run,command,apply});
    await require('./theme-marks-check')({evaluate,run,command,apply,shot});
    console.log('Bookmark bridge passed: continuous geometry and matching spine axes, nested and collapsed bookmarks, empty bookmarks, 13 themes × 4 layouts, consistent strokes at three display scales, centered arrows and contrasting highlights, and other styles unchanged.');

  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
