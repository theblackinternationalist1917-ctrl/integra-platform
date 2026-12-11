#!/usr/bin/env node
'use strict';
// Inspect a Luna pipeline run's real persisted plan in an isolated Electron profile.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { launch, delay } = require('./gui_cdp');

(async () => {
  const [profileArg, vaultArg, id, title, outArg] = process.argv.slice(2);
  assert(profileArg && vaultArg && id && title, 'Usage: profile vault plan-id plan-title');
  const profile = path.resolve(profileArg), vault = path.resolve(vaultArg);
  const out = outArg ? path.resolve(outArg) : path.join(__dirname, 'results/luna-goal-pipeline');
  await fs.mkdir(out, { recursive: true });
  await fs.mkdir(vault, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Luna goal pipeline test\n');
  const engine = path.join(out, 'review-engine.sh');
  await fs.writeFile(engine, `#!/bin/sh\nexec "${path.resolve(__dirname, '../.venv/bin/python')}" "${path.resolve(__dirname, '../runtime.py')}" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(out, 'review.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'review', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'review', keychain]);
  const planFile = path.join(profile, 'goals/plans', id + '.json');
  const disk = async () => JSON.parse(await fs.readFile(planFile, 'utf8'));
  const before = await disk();
  let app;
  try {
    app = await launch('luna-goal-review', { openGoals: true, profile, vault, engine, keychain, out });
    assert(await app.until(`document.querySelector('.gv-title')?.value===${JSON.stringify(title)}
      || [...document.querySelectorAll('.gh-card')].some(c=>c.textContent.includes(${JSON.stringify(title)}))`), 'Saved plan appears in Goals');
    if (!await app.page.js(`document.querySelector('.gv-title')?.value===${JSON.stringify(title)}`))
      assert(await app.clickText('.gh-card', title));
    const count = nodes => nodes.reduce((n, g) => n + 1 + count(g.children || []), 0);
    const total = count(before.children);
    assert(await app.until(`document.querySelectorAll('.gm-node').length === ${total}`), 'Every generated node renders');
    const { js, send } = app.page;
    await send('Page.bringToFront');
    await js("document.documentElement.dataset.motion='off'; true");
    await js("document.querySelector('.goals-split-close')?.click(); true");
    await delay(400);
    await js("if(document.querySelector('#panel-right').dataset.open==='true')document.querySelector('#toggle-right').click();true");
    await delay(600);
    assert.equal(await js("document.querySelectorAll('.gm-link').length"), before.canvas.links.length);
    assert.equal(await js("document.querySelectorAll('.gm-hierarchy-link').length"),
      total - before.children.length - (before.canvas.routes || []).filter(r => r.hidden).length,
      'Hidden progression paths remain hidden');
    assert.equal(await js("document.querySelectorAll('.gm-ink-stroke').length"), (before.canvas.drawings || []).length,
      'Assistant drawings render');
    await app.shot('03-luna-readable-opening');
    await js("document.querySelector('.gm-tool[title=\"Fit the plan in view\"]').click();true");
    await delay(450);
    assert(await js(`(() => {
      const v=document.querySelector('.gm-viewport').getBoundingClientRect(), bar=document.querySelector('.gm-artbar').getBoundingClientRect();
      return [...document.querySelectorAll('.gm-node')].every(n => {
        const r=n.getBoundingClientRect();
        return r.left>=v.left && r.right<=v.right && r.top>=bar.bottom && r.bottom<=v.bottom-52;
      });
    })()`), 'Fit includes every node and label above the toolbar');
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:5,y:5});
    await app.shot('04-luna-full-canvas');
    await js("document.querySelector('.gm-art-tool[data-tool=move]').click();true");
    const linkPoint = await js(`(() => {
      const p=document.querySelector('.gm-link').previousElementSibling, at=p.getPointAtLength(p.getTotalLength()/2);
      const s=new DOMPoint(at.x,at.y).matrixTransform(p.getScreenCTM());return {x:s.x,y:s.y};
    })()`);
    const restOpacity = await js("Number(getComputedStyle(document.querySelector('.gm-link')).strokeOpacity)");
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...linkPoint});await delay(200);
    const hoverOpacity = await js("Number(getComputedStyle(document.querySelector('.gm-link')).strokeOpacity)");
    assert(restOpacity <= 0.3 && hoverOpacity >= 0.9, 'Connections stay faint until hovered');
    await send('Input.dispatchMouseEvent',{type:'mousePressed',...linkPoint,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',...linkPoint,button:'left',clickCount:1});
    assert(await app.until("!document.querySelector('.gm-connection-tools').hidden"), 'Wide link target opens connection controls');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape'});
    assert(await js("!!document.querySelector('.gv-title') && document.querySelector('.gm-connection-tools').hidden"), 'Escape closes connection controls without leaving the canvas');
    // Use an actually visible node, preserving the zoom and avoiding off-screen input.
    const target = await js(`(() => {
      const v = document.querySelector('.gm-viewport').getBoundingClientRect();
      for (const n of document.querySelectorAll('.gm-node')) {
        const r = n.querySelector('.gm-hit').getBoundingClientRect();
        const x = r.x + r.width/2, y = r.y + r.height/2;
        if (x>v.left+70 && x<v.right-160 && y>v.top+70 && y<v.bottom-100)
          return {id:n.dataset.id,x,y,px:parseFloat(n.style.left),py:parseFloat(n.style.top)};
      }
    })()`);
    assert(target, 'A node is visible for native mouse input');
    const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button:'left', ...more });
    await mouse('mouseMoved', target.x, target.y);
    await mouse('mousePressed', target.x, target.y, {clickCount:1,buttons:1});
    for (let i=1;i<=6;i++) await mouse('mouseMoved',target.x+i*10,target.y+i*5,{buttons:1});
    await mouse('mouseReleased',target.x+60,target.y+30,{clickCount:1});
    await delay(400);
    const moved = await disk();
    assert.notDeepEqual(moved.canvas.positions[target.id],before.canvas.positions[target.id]);
    assert.deepEqual(moved.children,before.children,'Mouse drag preserves progression');
    await js("document.querySelector('.gm-viewport').focus(); document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}));true");
    await delay(400);
    const restored = await disk();
    assert.deepEqual(restored.canvas,before.canvas,'Undo restores generated layout and links');
    assert.deepEqual(restored.children,before.children);
    assert.deepEqual(app.errors(),[]);
    const result = {nodes:total,links:before.canvas.links.length,fit_all_nodes_and_labels:true,link_mouse_target:true,restOpacity,hoverOpacity,mouse_drag:true,undo:true,progression_preserved:true,renderer_errors:[]};
    await fs.writeFile(path.join(out,'gui-review.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally {
    app?.page?.close(); app?.main?.close();
    if(app) try {process.kill(-app.child.pid,'SIGTERM');} catch {}
    execFileSync('/usr/bin/security',['delete-keychain',keychain]);
  }
})().catch(e => {console.error(e); process.exitCode=1;});
