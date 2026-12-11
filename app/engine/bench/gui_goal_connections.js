#!/usr/bin/env node
'use strict';
// Native mouse gestures against disposable data: geometry, persistence, undo and progression.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { launch, delay, GUI } = require('./gui_cdp');
const { GoalStore } = require(path.join(GUI, 'src/main/goals/store'));
(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-connections-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  const out = path.join(__dirname, 'results/gui-goal-connections');
  const colorsOnly = process.argv.includes('--colors-only');
  await fs.mkdir(profile); await fs.mkdir(vault); await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Connection test\n');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: 'http://localhost:9/v1', model: 'synthetic-demo', verifier: 'rules',
  } } }));
  const engine = path.join(scratch, 'engine.sh'), keychain = path.join(scratch, 'test.keychain-db');
  await fs.writeFile(engine, `#!/bin/sh\nexec "${path.resolve(__dirname, '../.venv/bin/python')}" "${path.resolve(__dirname, '../runtime.py')}" "$@"\n`, { mode: 0o755 });
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  const store = new GoalStore(profile);
  const saved = await store.save({ title: 'Connections', children: [
    { id: 'root', title: 'Start', ordered: true, children: [{ id: 'read', title: 'Read' }, { id: 'quiz', title: 'Practice', kind: 'problems' }] },
    { id: 'next', title: 'Finish' },
  ], canvas: { positions: { root: { x: 250, y: 140 }, next: { x: 250, y: 550 }, read: { x: 650, y: 140 }, quiz: { x: 650, y: 420 } }, links: colorsOnly ? [{from:'root',to:'next',fromSide:'bottom',toSide:'top',style:'straight'}] : [] } });
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'goals/plans', saved.id + '.json'), 'utf8'));
  const original = (await disk()).children;
  let app;
  try {
    app = await launch('connections', { openGoals: true, profile, vault, engine, keychain, out });
    assert(await app.until("!!document.querySelector('.gh-card')"),'plan cards loaded');
    assert(await app.clickText('.gh-card', 'Connections'));
    if(!await app.until("document.querySelectorAll('.gm-node').length===4")){console.log(app.output);await app.shot('failed-start');throw new Error('Goal view did not render');}
    const { js, send } = app.page;
    await app.main.js("(()=>{const w=process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'));w.show();w.focus();return true;})()");
    await send('Page.bringToFront');
    await js("document.documentElement.dataset.motion='off';true"); await delay(800);
    const rect = selector => js(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    const port = (id, side) => rect(`.gm-node[data-id="${id}"] .gm-port-${side}`);
    const mouse = (type, p, extra={}) => send('Input.dispatchMouseEvent', {type,...p,button:'left',...extra});
    const click = async p => {await mouse('mouseMoved',p);await mouse('mousePressed',p,{buttons:1,clickCount:1});await mouse('mouseReleased',p,{clickCount:1});};
    const drag = async (a,b,release=true,modifiers=0) => {
      await mouse('mouseMoved',a,{modifiers});await mouse('mousePressed',a,{buttons:1,clickCount:1,modifiers});
      for(let i=1;i<=8;i++)await mouse('mouseMoved',{x:a.x+(b.x-a.x)*i/8,y:a.y+(b.y-a.y)*i/8},{buttons:1,modifiers});
      if(release)await mouse('mouseReleased',b,{clickCount:1,modifiers});
    };
    const key = async (key,modifiers=0) => {
      await send('Input.dispatchKeyEvent',{type:'keyDown',key,modifiers});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key,modifiers});
    };
    const pathPoint = (selector, fraction=0.5) => js(`(() => {
      const p=document.querySelector(${JSON.stringify(selector)}),at=p.getPointAtLength(p.getTotalLength()*${fraction});
      const s=new DOMPoint(at.x,at.y).matrixTransform(p.getScreenCTM());return {x:s.x,y:s.y};})()`);
    const menuChoice = async label => {
      const toolbarLabel={'Straight line':'Straight','Curved line':'Curve','Elbow line':'Elbow','Add bend here':'+ Bend'}[label] || label;
      const p=await js(`(() => {const b=[...document.querySelectorAll('.ex-menu-item,.gm-connection-control')].find(b=>b.textContent===${JSON.stringify(toolbarLabel)});if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      assert(p,'Menu choice '+label); await click(p);await delay(350);
    };
    // The pen's style and the view options live in the art bar's panels: open one, set, close it.
    const panelSelect = async (button, selector, value) => {
      await js(`document.querySelector(${JSON.stringify(button)}).click();true`); await delay(150);
      const was = await js(`(() => {const s=document.querySelector(${JSON.stringify(selector)});const v=s.value;${value === undefined ? '' : `s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change'));`}return v;})()`);
      await js("document.querySelector('.gm-art-pop > button')?.click();true"); await delay(150);
      return was;
    };
    const open = async (selector='.gm-link',fraction=0.5,context=false) => {
      const p=await pathPoint(selector,fraction);
      if(context){await mouse('mousePressed',p,{button:'right',buttons:2,clickCount:1});await mouse('mouseReleased',p,{button:'right',clickCount:1});}
      else await click(p);
      assert(await app.until(context ? "!!document.querySelector('.ex-menu')" : "!document.querySelector('.gm-connection-tools').hidden"));
    };
    // The canvas opens with Select in hand, so a plain drag on a goal moves it; the Pen is one click
    // away, and its first stroke on empty canvas draws and undoes cleanly.
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"move\"]').getAttribute('aria-pressed')"),'true','Select is in hand when the canvas opens');
    assert(await js("document.querySelector('.gm-pen-color').hidden"),'no pen style until the Pen is picked');
    assert.equal(await panelSelect('.gm-pen-color', '.gm-connector-mode'), 'structured', 'connectors default to structured routing');
    const backgroundHome=(await disk()).canvas;
    assert.equal(await js("document.querySelector('.gm-viewport').dataset.background"),'plain');
    for (const value of ['dots','grid']) {
      await panelSelect('.gm-view-more', '.gm-background', value);await delay(350);
      assert.equal((await disk()).canvas.background,value);
      assert.equal(await js("document.querySelector('.gm-viewport').dataset.background"),value);
      assert.equal(await js("getComputedStyle(document.querySelector('.gm-viewport')).backgroundImage" )==='none',value==='plain');
      assert.deepEqual((await disk()).children,original);
    }
    await js("document.querySelector('.gv-back').click();true");await app.clickText('.gh-card','Connections');await delay(450);
    assert.equal(await panelSelect('.gm-view-more', '.gm-background'),'grid','background is restored when reopening the plan');
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    // Reopening keeps history for the same plan; graph paper restores to dots.
    assert.equal((await disk()).canvas.background,'dots');
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.deepEqual((await disk()).canvas,backgroundHome);
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-viewport')).backgroundImage"),'none');
    console.log('ok Dotted, Graph paper and Plain white persist, reopen and undo without changing progression');
    const emptySpot = async () => js(`(() => {
      const v=document.querySelector('.gm-viewport').getBoundingClientRect();
      const nodes=[...document.querySelectorAll('.gm-medal')].map(n=>{const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});
      for(let y=v.y+200;y<v.y+v.height-140;y+=110)for(let x=v.x+100;x<v.x+v.width-100;x+=110)
        if(nodes.every(n=>Math.hypot(n.x-x,n.y-y)>140) && !document.elementFromPoint(x,y)?.closest('.gm-node, .gm-link-group, .gm-tools, .gm-artbar, .gd'))return {x,y};
    })()`);
    if (!colorsOnly) {
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    const spot0=await emptySpot();
    assert(spot0,'Empty canvas space for the pen-on-open check');
    const firstStroke=[];
    for(let i=0;i<=24;i++){const t=i/24*Math.PI*1.3;firstStroke.push({x:spot0.x+Math.cos(t)*55,y:spot0.y+Math.sin(t)*55});}
    await app.main.js("(()=>{const w=process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'));w.show();w.focus();return true;})()");
    await send('Page.bringToFront');
    await mouse('mouseMoved',firstStroke[0]);
    await mouse('mousePressed',firstStroke[0],{buttons:1,clickCount:1});
    for(const p of firstStroke.slice(1))await mouse('mouseMoved',p,{buttons:1});
    await mouse('mouseReleased',firstStroke.at(-1),{buttons:0,clickCount:1});
    // The stroke is finished when it is drawn as ink (the Pen stays in hand, so the canvas keeps its
    // drawing class throughout — that class cannot say the release happened).
    assert(await app.until("document.querySelectorAll('.gm-ink-stroke').length===1"),'native pen release completed');
    await delay(400);
    if(!(await disk()).canvas.drawings){await app.shot('failed-first-stroke');console.log(await js("({focus:document.hasFocus(),tool:document.querySelector('.gm-art-tool[aria-pressed=true]')?.textContent,classes:document.querySelector('.gm-viewport').className})"));}
    assert.equal((await disk()).canvas.drawings?.length,1,'with the Pen picked, a drag on empty canvas draws');
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.equal((await disk()).canvas.drawings,undefined,'the on-open stroke undoes without touching goals');
    console.log('ok Select is in hand on open; with the Pen picked a first drag draws and undoes');
    }
    // Node, port and link gestures need Move in hand; switch back before the geometry checks.
    await click(await rect('.gm-art-tool[data-tool="move"]'));
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"move\"]').getAttribute('aria-pressed')"),'true','Move tool selected before node and port gestures');
    console.log('ok Move tool is in hand for the canvas gestures');

    await app.main.js("(()=>{const w=process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'));w.show();w.focus();return true;})()");
    await send('Page.bringToFront');
    assert(await app.until('document.hasFocus()'));
    if (!colorsOnly) { await drag(await port('root','bottom'), await port('next','top'));await delay(450); }
    assert.deepEqual((await disk()).canvas.links,[{from:'root',to:'next',fromSide:'bottom',toSide:'top',style:'straight'}]);
    assert.equal(await js("document.querySelector('.gm-link').getAttribute('d')"),'M250 174 L250 516');
    assert.equal(await js("document.querySelector('.gm-link').dataset.color"),'muted','default connector is gray');
    await mouse('mouseMoved',await emptySpot());
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-link')).strokeOpacity"),'0.6');
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-hierarchy-link')).strokeOpacity"),'0.6');
    console.log(colorsOnly ? 'ok saved structured connection uses the default gray' : 'ok bottom-to-top gesture stays perfectly vertical and preserves both ports');
    await open();
    await mouse('mouseMoved',await emptySpot());
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-link')).strokeOpacity"),'1','selected line stays fully visible away from the pointer');
    await click(await rect('[title="Close connection controls"]'));
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-link')).strokeOpacity"),'0.6','closing selection restores normal opacity');
    console.log('ok connectors are readable at 60% and fully visible while hovered or selected');
    await open();
    await menuChoice('Color…');
    assert(await js("(()=>{const r=document.querySelector('.gm-goal-colors').getBoundingClientRect();return r.width<=240&&r.height<=140;})()"),'color selector stays compact');
    await click(await rect('.gm-goal-colors [data-color="purple"]'));await delay(350);
    assert.equal((await disk()).canvas.links[0].color,'purple');
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-link')).stroke"),'rgb(137, 100, 173)');
    await js("(() => {const h=document.querySelector('.gm-goal-colors .gm-color-hex');h.value='#17ab89';h.dispatchEvent(new Event('change'));return true;})()");await delay(350);
    assert.equal((await disk()).canvas.links[0].color,'#17ab89');
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-link')).stroke"),'rgb(23, 171, 137)');
    await click(await rect('.gm-goal-colors > button'));
    const nodeSpot=await rect('.gm-node[data-id="root"] .gm-hit');
    await mouse('mouseMoved',nodeSpot);
    await mouse('mousePressed',nodeSpot,{button:'right',buttons:2,clickCount:1});await mouse('mouseReleased',nodeSpot,{button:'right',clickCount:1});
    await menuChoice('Goal color…');
    await click(await rect('.gm-goal-colors [data-color="blue"]'));await delay(350);
    assert.equal((await disk()).canvas.nodeColors.root,'blue');
    await js("(() => {const h=document.querySelector('.gm-goal-colors .gm-color-picker');h.value='#8866cc';h.dispatchEvent(new Event('change'));return true;})()");await delay(350);
    assert.equal((await disk()).canvas.nodeColors.root,'#8866cc');
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-node[data-id=root] .gm-face')).borderTopColor"),'rgb(136, 102, 204)');
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-node[data-id=root] .gm-face')).backgroundColor"),'rgb(136, 102, 204)');
    assert(await js("[...document.querySelectorAll('.gm-node[data-id=root] .gm-port')].every(p=>getComputedStyle(p).backgroundColor==='rgb(136, 102, 204)')"),'all four attachment dots match the sphere');
    await mouse('mouseMoved',await port('root','top'));
    assert.equal(await js("getComputedStyle(document.querySelector('.gm-node[data-id=root] .gm-port-top')).backgroundColor"),'rgb(136, 102, 204)','hover keeps the selected goal color');
    assert.deepEqual((await disk()).children,original);
    await app.shot('06-custom-goal-and-connector-colors');
    await click(await rect('.gm-goal-colors .gm-color-default'));await delay(350);
    assert.equal((await disk()).canvas.nodeColors,undefined);
    await click(await rect('.gm-goal-colors > button'));
    await js("document.querySelector('.gm-viewport').focus();true");
    for(let i=0;i<5;i++){await key('z',2);await delay(200);}
    assert.deepEqual((await disk()).canvas.links,[{from:'root',to:'next',fromSide:'bottom',toSide:'top',style:'straight'}]);
    assert.equal((await disk()).canvas.nodeColors,undefined);
    // The pen's style sits beside the Pen, shown while it is in hand.
    assert(await js("document.querySelector('.gm-pen-color').hidden"), 'no pen style while Select is in hand');
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    await click(await rect('.gm-pen-color'));
    assert(await js("document.querySelector('.gm-goal-colors').getAttribute('aria-label')==='Pen'"), 'the pen style panel opens');
    await click(await rect('.gm-goal-colors > button'));
    await click(await rect('.gm-art-tool[data-tool="move"]'));
    assert.deepEqual(app.errors(),[]);
    console.log('ok presets, custom hex and native picker persist, render and undo without changing progression');
    if(process.argv.includes('--colors-only')) return;

    await app.shot('01-straight-vertical');
    if(await js("!!document.querySelector('.gd-close') && document.querySelector('.gd-close').getClientRects().length>0")){await click(await rect('.gd-close'));await delay(400);}
    await click(await rect('.gm-tool[title="Fit the plan in view"]'));await delay(700);
    await open();await menuChoice('Curved line');
    assert.match(await js("document.querySelector('.gm-link').getAttribute('d')"),/ C/);
    await open('.gm-link',0.5,true);await menuChoice('End side…');await menuChoice('Left');
    assert.equal((await disk()).canvas.links[0].toSide,'left');
    await open();await menuChoice('Elbow line');
    assert.match(await js("document.querySelector('.gm-link').getAttribute('d')"),/ Q/);
    console.log('ok line-style and endpoint menus preserve chosen geometry');
    await open();await menuChoice('Straight line');
    await open();await menuChoice('Add bend here');
    assert.equal((await disk()).canvas.links[0].waypoints.length,1);
    const handle=await rect('.gm-route-handle[data-route-handle="0"]');
    await drag(handle,{x:handle.x+120,y:handle.y+30});await delay(450);
    const bent=(await disk()).canvas;
    assert.equal(bent.links[0].waypoints.length,1);
    assert.match(await js("document.querySelector('.gm-link').getAttribute('d')"),/^M250 174 L/);
    assert.equal(await js("document.querySelectorAll('.gm-route-handle').length"),3);
    console.log('ok mouse dragging a bend saves its canvas position');
    await app.shot('02-custom-bend');
    const bendPoint=await pathPoint('.gm-link',0.25);
    await mouse('mousePressed',bendPoint,{buttons:1,clickCount:2});await mouse('mouseReleased',bendPoint,{clickCount:2});await delay(350);
    assert.equal((await disk()).canvas.links[0].waypoints.length,2);
    const newHandle=await rect('.gm-route-handle[data-route-handle="0"]');
    await mouse('mousePressed',newHandle,{buttons:1,clickCount:2});await mouse('mouseReleased',newHandle,{clickCount:2});await delay(350);
    assert.deepEqual((await disk()).canvas,bent);
    console.log('ok double-click adds and removes bends directly without creating a goal');
    const endHandle=await rect('.gm-route-handle[data-route-handle="toSide"]');
    await drag(endHandle,await port('next','top'));await delay(400);
    assert.equal((await disk()).canvas.links[0].toSide,'top');
    console.log('ok endpoint handle can be dragged to another side on its goal');
    const beforeCancel=(await disk()).canvas, h=await rect('.gm-route-handle[data-route-handle="0"]');
    await drag(h,{x:h.x-70,y:h.y+20},false);await key('Escape');await mouse('mouseReleased',{x:h.x-70,y:h.y+20},{clickCount:1});await delay(350);
    assert.deepEqual((await disk()).canvas,beforeCancel);
    console.log('ok Escape cancels a bend drag without saving');
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.deepEqual((await disk()).canvas,bent);
    console.log('ok undo restores connection geometry');
    const pullAt=await js(`(() => {
      const p=document.querySelector('.gm-link'),group=p.closest('.gm-link-group');
      for(const fraction of [.35,.65,.5,.2,.8]) {
        const at=p.getPointAtLength(p.getTotalLength()*fraction),s=new DOMPoint(at.x,at.y).matrixTransform(p.getScreenCTM());
        const hit=document.elementFromPoint(s.x,s.y);
        if(hit?.closest('.gm-link-group')===group && !hit.closest('.gm-route-handle,.gm-tools,.gm-artbar'))return {x:s.x,y:s.y};
      }
    })()`);
    assert(pullAt,'an unobstructed part of the actual connection for reshaping');
    await drag(pullAt,{x:pullAt.x+70,y:pullAt.y-30});await delay(350);
    assert.equal((await disk()).canvas.links[0].style,'curved');
    assert.match(await js("document.querySelector('.gm-link').getAttribute('d')"),/ C/);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.deepEqual((await disk()).canvas,bent);
    console.log('ok dragging the line itself deforms a smooth curve, with undo');
    await open('.gm-hierarchy-link[data-from="root"][data-to="quiz"]');await menuChoice('Straight line');
    assert.equal((await disk()).canvas.routes[0].style,'straight');
    assert.deepEqual((await disk()).children,original);
    console.log('ok progression path styling changes only presentation');
    const final=(await disk()).canvas;
    await js("document.querySelector('.gv-back').click();true");await app.clickText('.gh-card','Connections');await delay(450);
    assert.deepEqual((await disk()).canvas,final);
    assert.match(await js("document.querySelector('.gm-hierarchy-link[data-to=\"quiz\"]').getAttribute('d')"),/^M.* L/);
    assert.deepEqual(app.errors(),[]);
    await app.shot('03-restored-custom-connections');
    console.log('ok reopening restores all geometry with no renderer errors');
    // Reopening the plan keeps the Move tool in hand; pick the Pen to draw freehand.
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"pen\"]').getAttribute('aria-pressed')"),'true','the Pen is in hand for freehand drawing');
    await click(await rect('.gm-pen-color'));
    await click(await rect('.gm-goal-colors [data-color="accent"]'));
    await click(await rect('.gm-goal-colors > button'));
    const v=await js("(() => {const r=document.querySelector('.gm-viewport').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()");
    const inkOrigin=await js(`(() => {
      const nodes=[...document.querySelectorAll('.gm-medal')].map(n=>{const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});
      for(let y=${v.y}+200;y<${v.y+v.height}-140;y+=140)for(let x=${v.x}+100;x<${v.x+v.width}-100;x+=140)
        if(nodes.every(n=>Math.hypot(n.x-x,n.y-y)>140) && !document.elementFromPoint(x,y)?.closest('.gm-node, .gm-link-group, .gm-tools, .gm-artbar, .gd'))return {x,y};
    })()`);
    assert(inkOrigin,'Empty canvas space for an unattached sketch');
    const ink=[];
    for(let i=0;i<=30;i++){const t=i/30*Math.PI*1.7;ink.push({x:inkOrigin.x+Math.cos(t)*70,y:inkOrigin.y+Math.sin(t)*70});}
    await app.main.js("(()=>{const w=process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'));w.show();w.focus();return true;})()");
    await mouse('mouseMoved',ink[0]);
    await mouse('mousePressed',ink[0],{buttons:1,clickCount:1});
    for(const p of ink.slice(1))await mouse('mouseMoved',p,{buttons:1});
    await mouse('mouseReleased',ink.at(-1),{clickCount:1});await delay(400);
    const drawn=(await disk()).canvas;
    assert.equal(drawn.drawings.length,1);assert.equal(drawn.drawings[0].color,'accent');assert(drawn.drawings[0].points.length>10);
    assert.deepEqual((await disk()).children,original);
    assert.match(await js("document.querySelector('.gm-ink-stroke').getAttribute('d')"),/ Q/);
    console.log('ok freehand canvas drawing saves a smooth personal stroke without changing goals');
    await app.shot('04-freehand-canvas');
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.equal((await disk()).canvas.drawings,undefined);
    await key('z',10);await delay(350);assert.deepEqual((await disk()).canvas,drawn);
    console.log('ok drawings share canvas undo and redo');
    await click(await rect('.gm-art-tool[data-tool="eraser"]')); // eraser in hand
    await click(await pathPoint('.gm-ink-stroke'));await delay(350);
    assert.equal((await disk()).canvas.drawings,undefined);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.deepEqual((await disk()).canvas,drawn);
    await click(await rect('.gm-art-tool[data-tool="move"]')); // back to moving goals
    console.log('ok eraser removes a stroke and undo restores it');
    const ground=await emptySpot(); assert(ground,'unobstructed ground for the context menu');
    const expected=await js(`(() => {const r=document.querySelector('.gm-viewport').getBoundingClientRect(),t=new DOMMatrix(getComputedStyle(document.querySelector('.gm-canvas')).transform);return {x:(${ground.x}-r.x-t.e)/t.a,y:(${ground.y}-r.y-t.f)/t.d};})()`);
    await mouse('mousePressed',ground,{button:'right',buttons:2,clickCount:1});await mouse('mouseReleased',ground,{button:'right',clickCount:1});
    await menuChoice('Add goal here');
    const added=(await disk()).children.at(-1),placed=(await disk()).canvas.positions[added.id];
    assert.equal(added.title,'New goal');assert(Math.abs(placed.x-expected.x)<0.01&&Math.abs(placed.y-expected.y)<0.01);
    assert.deepEqual((await disk()).canvas.drawings,drawn.drawings);
    console.log('ok right-click adds a goal at the pointer and preserves drawings');
    await js("document.querySelector('.gd-close')?.click();document.querySelector('.gv-back').click();true");
    await app.clickText('.gh-new','New canvas');
    assert(await app.until("document.querySelector('.gv-title').value==='Untitled canvas'"));
    assert.equal(await js("document.querySelectorAll('.gm-node').length"),0);
    assert.equal(await js("document.querySelectorAll('.gm-ink-stroke').length"),0);
    assert.deepEqual(app.errors(),[]);
    await app.shot('05-new-empty-canvas');
    console.log('ok New canvas opens an empty workspace immediately');
    const fresh = (await new GoalStore(profile).list()).find(p => p.title === 'Untitled canvas');
    const freshDisk = async () => JSON.parse(await fs.readFile(path.join(profile, 'goals/plans', fresh.id + '.json'), 'utf8'));
    const blank = await js("(() => {const r=document.querySelector('.gm-viewport').getBoundingClientRect();return {x:r.x,y:r.y};})()");
    for (const [dx,dy] of [[120,180],[370,360],[140,570]]) {
      const p={x:blank.x+dx,y:blank.y+dy};
      await mouse('mousePressed',p,{button:'right',buttons:2,clickCount:1});await mouse('mouseReleased',p,{button:'right',clickCount:1});
      await menuChoice('Add goal here');await key('Enter');await delay(200); // keep the name typed in place
    }
    const freshBefore=await freshDisk(), ids=freshBefore.children.map(n=>n.id);
    await js("document.querySelector('.gm-tool[title=\"Fit the plan in view\"]').click();true");await delay(450);
    await click(await rect('.gm-art-tool[data-tool="pen"]')); // drawing resumes: pick the Pen
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"pen\"]').getAttribute('aria-pressed')"),'true','the Pen is in hand for the fresh-canvas trace');
    const centers=[];for(const id of ids)centers.push(await rect(`.gm-node[data-id="${id}"] .gm-medal`));
    const trace=[centers[0]];
    for(let n=1;n<centers.length;n++)for(let i=1;i<=20;i++) {
      const a=centers[n-1],b=centers[n],t=i/20;
      trace.push({x:a.x+(b.x-a.x)*t+Math.sin(t*Math.PI)*35,y:a.y+(b.y-a.y)*t});
    }
    await mouse('mousePressed',trace[0],{buttons:1,clickCount:1});
    for(const p of trace.slice(1))await mouse('mouseMoved',p,{buttons:1});
    const tail={x:trace.at(-1).x, y:trace.at(-1).y+70};
    await mouse('mouseMoved',tail,{buttons:1});
    await mouse('mouseReleased',tail,{clickCount:1});await delay(400);
    let attached=await freshDisk();
    assert.equal(attached.canvas.drawings,undefined);
    assert.deepEqual(attached.canvas.links.map(l=>[l.from,l.to]),[[ids[0],ids[1]],[ids[1],ids[2]]]);
    assert(attached.canvas.links.every(l=>l.style==='curved'&&!l.points&&!l.fromAnchor&&!l.toAnchor), 'default connectors use structured facing-side routes without sampled pen geometry');
    assert.deepEqual(attached.children,freshBefore.children);
    assert.match(await js("document.querySelector('.gm-link').getAttribute('d')"),/ C/);
    await click(await rect('.gm-art-tool[data-tool="move"]'));
    await app.shot('06-structured-connects-fresh-goals');
    console.log('ok default pen contacts become structured connectors without changing progression');
    // Freehand is an explicit choice: redraw the same contacts and retain all the inflections.
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    await panelSelect('.gm-pen-color', '.gm-connector-mode', 'freehand');
    await mouse('mousePressed',trace[0],{buttons:1,clickCount:1});
    for(const p of trace.slice(1))await mouse('mouseMoved',p,{buttons:1});
    await mouse('mouseReleased',trace.at(-1),{clickCount:1});await delay(400);
    const raw=await freshDisk();
    assert(raw.canvas.links.every(l=>l.points.length>10), 'Freehand retains the sampled connector rather than autocorrecting it');
    assert.deepEqual(raw.children,freshBefore.children);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(350);
    assert.deepEqual((await freshDisk()).canvas,attached.canvas, 'undo restores the structured connector');
    await panelSelect('.gm-pen-color', '.gm-connector-mode', 'smooth');
    await click(await rect('.gm-art-tool[data-tool="move"]'));
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    await mouse('mousePressed',trace[0],{buttons:1,clickCount:1});
    for(const p of trace.slice(1))await mouse('mouseMoved',p,{buttons:1});
    await mouse('mouseReleased',trace.at(-1),{clickCount:1});await delay(400);
    attached=await freshDisk();
    assert(attached.canvas.links.every(l=>l.style==='freehand'&&[2,3].includes(l.points.length)), 'optional Smooth keeps a corrected bow');
    await click(await rect('.gm-art-tool[data-tool="move"]'));
    console.log('ok Structured is the default; optional Freehand and Smooth preserve drawn shapes and share undo');
    const oldPath=await js("document.querySelector('.gm-organic-link').getAttribute('d')"), first=await rect(`.gm-node[data-id="${ids[0]}"] .gm-medal`);
    await drag(first,{x:first.x+45,y:first.y-25});await delay(350);
    assert.notEqual(await js("document.querySelector('.gm-organic-link').getAttribute('d')"),oldPath);
    assert.deepEqual((await freshDisk()).canvas.links,attached.canvas.links);
    assert.deepEqual((await freshDisk()).children,freshBefore.children);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(300);
    assert.deepEqual((await freshDisk()).canvas,attached.canvas);
    console.log('ok organic connections stay attached when goals move and undo restores the original view');
    const organicAt=await pathPoint('.gm-organic-link');
    await drag(organicAt,{x:organicAt.x+40,y:organicAt.y-20});await delay(350);
    assert.equal((await freshDisk()).canvas.links[0].style,'freehand');
    assert.notDeepEqual((await freshDisk()).canvas.links[0].points,attached.canvas.links[0].points);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(300);
    assert.deepEqual((await freshDisk()).canvas,attached.canvas);
    console.log('ok dragging an organic connector reshapes the stroke without changing its attachments');
    await click(await rect('.gm-art-tool[data-tool="eraser"]')); // eraser removes the organic connector
    await click(await pathPoint('.gm-organic-link'));await delay(350);
    assert.equal((await freshDisk()).canvas.links.length,1);
    await js("document.querySelector('.gm-viewport').focus();true");await key('z',2);await delay(300);
    assert.deepEqual((await freshDisk()).canvas,attached.canvas);
    assert.deepEqual(app.errors(),[]);
    console.log('ok the eraser removes an organic connector and undo restores it');
    // --- New tool model: the Pen is a mode that draws instead of moving goals; shapes place nodes. ---
    const walk = ns => ns.flatMap(n=>[n,...walk(n.children||[])]);
    const world = p => js(`(() => {const r=document.querySelector('.gm-viewport').getBoundingClientRect(),t=new DOMMatrix(getComputedStyle(document.querySelector('.gm-canvas')).transform);return {x:(${p.x}-r.x-t.e)/t.a,y:(${p.y}-r.y-t.f)/t.d};})()`);
    const near = (a,b,tol=2) => assert(a&&b&&Math.abs(a.x-b.x)<tol&&Math.abs(a.y-b.y)<tol,JSON.stringify({a,b}));
    // Adding is where the goal goes: double-click open ground for a goal named in place, right-click
    // for a milestone there. Both work with the Pen in hand, and a plain click with the Pen selects.
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    {
      const spot=await emptySpot(); assert(spot,'Empty canvas space to double-click');
      const before=walk((await freshDisk()).children).map(n=>n.id), exp=await world(spot);
      await mouse('mousePressed',spot,{buttons:1,clickCount:1});await mouse('mouseReleased',spot,{clickCount:1});
      await mouse('mousePressed',spot,{buttons:1,clickCount:2});await mouse('mouseReleased',spot,{clickCount:2});
      assert(await app.until("document.activeElement?.classList.contains('gm-rename')"),'the new goal is named where it appears');
      await send('Input.insertText',{text:'Typed in place'});await key('Enter');await delay(400);
      const plan=await freshDisk(), placed=walk(plan.children).find(n=>!before.includes(n.id));
      assert.equal(placed?.title,'Typed in place');near(plan.canvas.positions[placed.id],exp);
      assert.equal(plan.canvas.drawings,undefined,'a double-click with the Pen leaves no ink');
      await click(await rect(`.gm-node[data-id="${ids[1]}"] .gm-medal`));await delay(200);
      assert.equal(await js("document.querySelector('.gm-node.is-selected')?.dataset.id"),ids[1],'a click with the Pen selects the goal');
      assert(await js("document.querySelector('.gd').hidden"),'selecting does not bury the canvas under the drawer');
      assert.equal(await js("document.querySelector('.go-row.is-selected')?.dataset.id"),ids[1],'the outline follows the selection');
      console.log('ok double-click adds a goal named in place, and a click with the Pen selects without ink');
      const spot2=await emptySpot(); assert(spot2,'Empty canvas space for the ground menu');
      const before2=walk((await freshDisk()).children).map(n=>n.id);
      await mouse('mousePressed',spot2,{button:'right',buttons:2,clickCount:1});await mouse('mouseReleased',spot2,{button:'right',clickCount:1});
      await menuChoice('Add milestone here');await key('Enter');await delay(300);
      const milestone=walk((await freshDisk()).children).find(n=>!before2.includes(n.id));
      assert.equal(milestone?.kind,'milestone');
      console.log('ok right-click adds a milestone at the pointer');
    }
    // With the Pen in hand a drag across a goal draws freehand connection(s) instead of moving it
    // and writes no drawing; the SAME drag with Shift still moves the goal and writes none either.
    await click(await rect('.gm-art-tool[data-tool="pen"]'));
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"pen\"]').getAttribute('aria-pressed')"),'true');
    // These two goals, NOT ids[0]: a goal added above may sit near ids[0]'s
    // medal, so a press there lands on the child — the probe would be pressing a different goal than
    // it names. The assertion below measures what the point actually resolves to, so an overlap reads
    // as a broken probe rather than as a wrong result about the app.
    const penNode=ids[1], penTarget=ids[2];
    await click(await rect('.gm-tool[title="Fit the plan in view"]')); await delay(500);
    const mFrom=await rect(`.gm-node[data-id="${penNode}"] .gm-medal`), mTo=await rect(`.gm-node[data-id="${penTarget}"] .gm-medal`);
    assert.equal(await js(`(()=>{const e=document.elementFromPoint(${mFrom.x},${mFrom.y});return e&&e.closest('.gm-node')?e.closest('.gm-node').dataset.id:'none';})()`),penNode,'the probe presses the goal it means to press');
    // The connector between the two goals before the stroke. A count is the wrong measure here: the
    // pen replaces the entry for a pair it already knows rather than adding a second one, so the
    // stroke has to be recognised by the connection it rewrote.
    const joining = plan => [...(plan.canvas.links || []), ...(plan.canvas.routes || [])].find(l =>
      (l.from === penNode && l.to === penTarget) || (l.from === penTarget && l.to === penNode));
    const home = await freshDisk(), goalHome = home.canvas.positions[penNode], linkHome = joining(home);
    await drag(mFrom,mTo);await delay(400);
    const penDrag=await freshDisk();
    assert.deepEqual(penDrag.canvas.positions[penNode],goalHome,'pen drag never moves the goal');
    assert.equal(penDrag.canvas.drawings,undefined,'pen drag writes no drawing');
    const linkNow=joining(penDrag);
    assert(linkNow && linkNow.style==='freehand','the pen stroke becomes a freehand connection between the two goals');
    assert.notDeepEqual(linkNow,linkHome,'and the stroke is what wrote it, not the connection that was already there');
    console.log('ok with the Pen in hand a drag across a goal draws a connection instead of moving it');
    const shiftHome=(await freshDisk()).canvas.positions[penNode];
    await drag(mFrom,{x:mFrom.x+60,y:mFrom.y+40},true,8);await delay(400);
    const shiftDrag=await freshDisk();
    assert.notDeepEqual(shiftDrag.canvas.positions[penNode],shiftHome,'Shift keeps the goal in hand even with the Pen armed');
    assert.equal(shiftDrag.canvas.drawings,undefined,'Shift drag writes no drawing');
    console.log('ok Shift with the Pen armed still moves the goal and writes no drawing');
  } finally {
    if(app) await fs.writeFile(path.join(out,'app.log'),app.output);
    app?.page?.close();app?.main?.close();
    if(app)try{process.kill(-app.child.pid,'SIGTERM');}catch{}
    execFileSync('/usr/bin/security',['delete-keychain',keychain]);await fs.rm(scratch,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
