#!/usr/bin/env node
'use strict';
// Real mouse input against the source app, using only a throwaway profile/vault.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { launch, delay, GUI } = require('./gui_cdp');
const { GoalStore } = require(path.join(GUI, 'src/main/goals/store'));
(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-canvas-gui-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  const out = path.join(__dirname, 'results', 'gui-goal-canvas');
  await fs.mkdir(vault); await fs.mkdir(profile); await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', model: 'synthetic-demo', verifier: 'rules' } } }));
  const engine = path.join(scratch, 'engine.sh');
  await fs.writeFile(engine, `#!/bin/sh\nexec "${path.resolve(__dirname, '../.venv/bin/python')}" "${path.resolve(__dirname, '../runtime.py')}" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'canvas.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'canvas', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'canvas', keychain]);
  const store = new GoalStore(profile);
  const seed = await store.save({ title: 'Canvas test', children: [
    { id: 'root', title: 'Prepare', ordered: true, children: [{ id: 'read', title: 'Read' }, { id: 'quiz', title: 'Quiz', kind: 'problems' }] },
    { id: 'next', title: 'Finish' },
  ] });
  const original = structuredClone((await store.raw(seed.id)).children);
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'goals/plans', seed.id + '.json'), 'utf8'));
  let app;
  try {
    app = await launch('canvas', { openGoals: true, vault, profile, engine, keychain, out });
    const { js, send } = app.page;
    await app.clickText('.gh-card', 'Canvas test');
    assert(await app.until("document.querySelectorAll('.gm-node').length === 4"));
    await js("document.documentElement.dataset.motion='off'; true");
    await delay(900);
    const rect = (selector) => js(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    const at = (id, part = '.gm-hit') => rect(`.gm-node[data-id="${id}"] ${part}`);
    const mouse = (type, p, more = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', ...more });
    const drag = async (a, b, finish = true) => {
      await mouse('mouseMoved', a); await mouse('mousePressed', a, { clickCount: 1, buttons: 1 });
      for (let i=1;i<=6;i++) await mouse('mouseMoved', {x:a.x+(b.x-a.x)*i/6,y:a.y+(b.y-a.y)*i/6}, {buttons:1});
      if (finish) await mouse('mouseReleased', b, {clickCount:1});
    };
    const pos = id => js(`(() => {const n=document.querySelector('.gm-node[data-id="${id}"]');return {x:parseFloat(n.style.left),y:parseFloat(n.style.top)};})()`);
    const close = (a,b) => {assert(Math.abs(a.x-b.x)<0.002 && Math.abs(a.y-b.y)<0.002,JSON.stringify({a,b}));};
    const z = () => js("parseFloat(document.querySelector('.gm-zoom').textContent)/100");
    // The canvas now opens with the Pen in hand; select Move before any goal gesture.
    await js("document.querySelector('.gm-art-tool[data-tool=\"move\"]').click(); true");
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"move\"]').getAttribute('aria-pressed')"), 'true', 'Move tool is in hand');
    console.log('ok Move tool is selected before the first goal gesture');
    const a = await at('read'), before = await pos('read');
    await drag(a, {x:a.x+135,y:a.y+70}); await delay(500);
    const moved = await pos('read');
    assert(moved.x > before.x + 100 && moved.y > before.y + 50);
    close((await disk()).canvas.positions.read, moved);
    assert(await js("document.querySelector('.gd').hidden"));
    assert.deepEqual((await disk()).children, original);
    console.log('ok drag moves and saves a goal without opening the drawer or changing progression');
    // The goal just moved right may now sit past the edge of a narrow canvas: bring it all in view.
    await js("document.querySelector('.gm-tool[title=\"Fit the plan in view\"]').click();true"); await delay(450);
    const from = await at('read', '.gm-port-right'), to = await at('next');
    await drag(from,to); assert(await app.until("document.querySelectorAll('.gm-link').length===1")); await delay(500);
    const connected = (await disk()).canvas.links;
    assert.equal(connected.length, 1);
    assert.equal(connected[0].from, 'read'); assert.equal(connected[0].to, 'next');
    assert.equal(connected[0].fromSide, 'right'); assert.equal(connected[0].style, 'straight');
    assert.equal(await js("document.querySelectorAll('.gm-link').length"),1);
    console.log('ok dragging a connection handle saves a visual connection');
    const pathBefore = await js("document.querySelector('.gm-link').getAttribute('d')");
    const b = await at('next'); await drag(b,{x:b.x+100,y:b.y-35}); await delay(400);
    assert.notEqual(await js("document.querySelector('.gm-link').getAttribute('d')"),pathBefore);
    console.log('ok connected paths follow dragged endpoints');
    const undone = await pos('next');
    await js("document.querySelector('.gm-viewport').focus(); document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true})); true");
    await delay(300); assert.notDeepEqual(await pos('next'),undone);
    await js("document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,shiftKey:true,bubbles:true})); true");
    await delay(300); assert.deepEqual(await pos('next'),undone);
    console.log('ok canvas undo and redo');
    const c = await at('read'), saved = await pos('read');
    await drag(c,{x:c.x+50,y:c.y+20},false);
    await js("document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true");
    await mouse('mouseReleased',{x:c.x+50,y:c.y+20},{clickCount:1}); await delay(300);
    assert.deepEqual(await pos('read'),saved); close((await disk()).canvas.positions.read,saved);
    console.log('ok Escape cancels a drag without persisting it');
    // Shift-click adds a goal, then both move together.
    await js("document.querySelector('.gd-close')?.click(); true");
    const clickAt = async (p, modifiers=0) => {await mouse('mousePressed',p,{clickCount:1,buttons:1,modifiers});await mouse('mouseReleased',p,{clickCount:1,modifiers});};
    await clickAt(await at('read'));
    await js("document.querySelector('.gm-tool[title=\"Fit the plan in view\"]').click();true");
    await delay(450);
    await clickAt(await at('next'),8); // CDP Shift = 8
    assert.equal(await js("document.querySelectorAll('.gm-node.is-selected').length"),2);
    const readBefore=await pos('read'), nextBefore=await pos('next'), g=await at('read');
    await drag(g,{x:g.x+55,y:g.y+45});await delay(350);
    const readAfter=await pos('read'),nextAfter=await pos('next');
    assert(Math.abs((readAfter.x-readBefore.x)-(nextAfter.x-nextBefore.x))<0.01);
    assert(Math.abs((readAfter.y-readBefore.y)-(nextAfter.y-nextBefore.y))<0.01);
    console.log('ok multi-select drags as a group');
    await app.shot('01-free-layout');
    // Arrange lives in the art bar's View panel.
    await js("document.querySelector('.gm-view-more').click();true"); await delay(150);
    await js("document.querySelector('.gm-arrange').click();true"); await delay(400);
    assert.deepEqual((await disk()).canvas.positions,{}); assert.equal((await disk()).canvas.links.length,1);
    console.log('ok Arrange restores tree placement and keeps visual links');
    const v=await rect('.gm-viewport');
    const dropAt={x:Math.round(v.x+140),y:Math.round(v.y+65)};
    const expected=await js(`(() => {const r=document.querySelector('.gm-viewport').getBoundingClientRect(),t=new DOMMatrix(getComputedStyle(document.querySelector('.gm-canvas')).transform);return {x:(${dropAt.x}-r.left-t.e)/t.a,y:(${dropAt.y}-r.top-t.f)/t.d};})()`);
    await js(`(() => {const t=document.querySelector('.gm-viewport'),dt=new DataTransfer();dt.setData('application/x-integra-paths','["Welcome.md"]');t.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientX:${dropAt.x},clientY:${dropAt.y}}));return true;})()`);
    await delay(500); const p=await disk();
    const walk = ns => ns.flatMap(n=>[n,...walk(n.children||[])]);
    const dropped=walk(p.children).find(n=>n.title==='Welcome');
    close(p.canvas.positions[dropped.id],expected);
    console.log('ok file drops create a goal at the mouse location');
    await js("document.querySelector('.gv-back').click();true"); await app.clickText('.gh-card','Canvas test'); await delay(400);
    close(await pos(dropped.id),expected);
    assert.equal(await js("document.querySelectorAll('.gm-link').length"),1);
    assert.deepEqual(app.errors(),[]);
    await app.shot('02-drop-layout');
    console.log('ok reopening restores canvas and the renderer has no errors');
  } finally {
    app?.page?.close(); app?.main?.close();
    if(app) try {process.kill(-app.child.pid,'SIGTERM');} catch {}
    execFileSync('/usr/bin/security',['delete-keychain',keychain]);
    await fs.rm(scratch,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
