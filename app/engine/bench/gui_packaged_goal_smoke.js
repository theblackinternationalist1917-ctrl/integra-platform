'use strict';
// Run the shipped executable on disposable data, including the saved Luna spiral.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { freePort, session, delay } = require('./gui_cdp');
(async () => {
  const app = path.resolve(process.argv[2]), scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-release-goals-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault'), keychain = path.join(scratch, 'test.keychain-db');
  const out = path.join(__dirname, 'results/canvas-colors-2026-10-11');
  await fs.mkdir(path.join(profile, 'goals/plans'), { recursive: true }); await fs.mkdir(vault); await fs.mkdir(out, { recursive: true });
  const plan = JSON.parse(await fs.readFile(path.join(__dirname, 'results/luna-goal-spiral-v5/final-plan.json'), 'utf8'));
  const first = plan.children[0].id;
  plan.canvas.nodeColors = { [first]: '#8964ad' };
  // Exercise default gray as well as an explicit saved custom color on the shipped renderer.
  delete plan.canvas.links[0].color;
  plan.canvas.links[1].color = '#17ab89';
  await fs.writeFile(path.join(profile, 'goals/plans', plan.id + '.json'), JSON.stringify(plan));
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Packaged goal canvas\n');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', model: 'synthetic-demo', verifier: 'rules' } } }));
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  let child, page, output = '';
  try {
    const version = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    // The app under test is the version the GUI source says it is building.
    assert.equal(version, require('/Users/anonymous/Documents/Integra GUI/package.json').version);
    const port = await freePort();
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Welcome.md', '--assistant-demo', '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
    child.stdout.on('data', b => output += b); child.stderr.on('data', b => output += b);
    for (let i = 0; i < 200 && !page; i++) {
      await delay(100);
      try { const p = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html'));
        if (p) page = await session(p.webSocketDebuggerUrl); } catch { /* booting */ }
    }
    assert(page, 'packaged renderer started');
    const until = async expr => { for(let i=0;i<120;i++){if(await page.js(expr))return true;await delay(100);}return false; };
    assert(await until("!!document.querySelector('.cm-content')"));
    await page.js("document.documentElement.dataset.motion='off';true");
    await page.js("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'G',shiftKey:true,bubbles:true}));true");
    assert(await until("!!document.querySelector('.gh-card')"));
    await page.js("document.querySelector('.gh-card').click();true");
    assert(await until("document.querySelectorAll('.gm-node').length===9"));
    // The pen's style and the background sit in the art bar's panels: read each, then close it.
    const panel = async (button, select) => { await page.js(`document.querySelector('${button}').click();true`); const v = await page.js(`document.querySelector('${select}').value`); await page.js("document.querySelector('.gm-art-pop > button').click();true"); return v; };
    assert.equal(await panel('.gm-pen-color', '.gm-connector-mode'), 'structured');
    assert.equal(await panel('.gm-view-more', '.gm-background'), 'plain');
    assert.equal(await page.js("getComputedStyle(document.querySelector('.gm-viewport')).backgroundColor"), 'rgb(255, 255, 255)');
    assert.equal(await page.js("getComputedStyle(document.querySelector('.gm-viewport')).backgroundImage"), 'none');
    assert.equal(await page.js(`document.querySelector('.gm-node[data-id="${first}"]').dataset.color`), '#8964ad');
    assert.equal(await page.js(`getComputedStyle(document.querySelector('.gm-node[data-id="${first}"] .gm-face')).backgroundColor`), 'rgb(137, 100, 173)');
    assert(await page.js(`[...document.querySelectorAll('.gm-node[data-id="${first}"] .gm-port')].every(p=>getComputedStyle(p).backgroundColor==='rgb(137, 100, 173)')`));
    // A connector crossing a locked sphere must leave its visible interior unchanged.
    await page.js("document.documentElement.dataset.motion='off';true");
    const lockedClip = await page.js("(()=>{const r=document.querySelector('.gm-node.is-locked .gm-medal').getBoundingClientRect(),side=Math.min(24,r.width/2);return {x:r.x+r.width/2-side/2,y:r.y+r.height/2-side/2,width:side,height:side,scale:1};})()");
    const baseline = await page.send('Page.captureScreenshot', { format: 'png', clip: lockedClip });
    await page.js("(()=>{const svg=document.querySelector('.gm-edges'),r=document.querySelector('.gm-node.is-locked .gm-medal').getBoundingClientRect(),p=new DOMPoint(r.x+r.width/2,r.y+r.height/2).matrixTransform(svg.getScreenCTM().inverse()),line=document.createElementNS('http://www.w3.org/2000/svg','path');line.id='smoke-crossing';line.setAttribute('d',`M${p.x-100} ${p.y} L${p.x+100} ${p.y}`);line.setAttribute('stroke','#ff0000');line.setAttribute('stroke-width','8');svg.append(line);return true;})()");
    const crossing = await page.send('Page.captureScreenshot', { format: 'png', clip: lockedClip });
    assert.deepEqual(Buffer.from(crossing.data,'base64'), Buffer.from(baseline.data,'base64'), 'opaque locked sphere masks a crossing connector');
    await page.js("document.querySelector('#smoke-crossing').remove();true");
    const defaultLine = `.gm-edge[data-from="${plan.canvas.links[0].from}"][data-to="${plan.canvas.links[0].to}"]:not(.gm-hierarchy-link)`;
    const customLine = `.gm-edge[data-from="${plan.canvas.links[1].from}"][data-to="${plan.canvas.links[1].to}"]:not(.gm-hierarchy-link)`;
    assert.equal(await page.js(`document.querySelector('${defaultLine}').dataset.color`), 'muted');
    assert.equal(await page.js(`getComputedStyle(document.querySelector('${defaultLine}')).stroke`), await page.js("(()=>{const p=document.createElement('span');p.style.color='var(--muted)';document.querySelector('.gm-viewport').append(p);const c=getComputedStyle(p).color;p.remove();return c;})()"));
    assert.equal(await page.js(`getComputedStyle(document.querySelector('${customLine}')).stroke`), 'rgb(23, 171, 137)');
    assert.equal(await page.js(`getComputedStyle(document.querySelector('${defaultLine}')).strokeOpacity`), '0.6');
    assert.equal(await page.js("getComputedStyle(document.querySelector('.gm-hierarchy-link')).strokeOpacity"), '0.6');
    await page.js("document.querySelector('.gm-art-tool[data-tool=move]').click();true");
    await page.js(`document.querySelector('${defaultLine}').dispatchEvent(new MouseEvent('click',{bubbles:true}));true`);
    assert(await until(`getComputedStyle(document.querySelector('${defaultLine}')).strokeOpacity==='1'`), JSON.stringify(await page.js(`(()=>{const p=document.querySelector('${defaultLine}');return {classes:p.getAttribute('class'),opacity:getComputedStyle(p).strokeOpacity,toolbar:!document.querySelector('.gm-connection-tools').hidden};})()`)));
    await page.js("document.querySelector('[title=\"Close connection controls\"]').click();true");
    assert(await until(`getComputedStyle(document.querySelector('${defaultLine}')).strokeOpacity==='0.6'`));
    await page.js(`document.querySelector('.gm-node[data-id="${first}"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:320,clientY:300}));true`);
    await page.js("[...document.querySelectorAll('.ex-menu-item')].find(b=>b.textContent==='Goal color…').click();true");
    await page.js("document.querySelector('.gm-goal-colors [data-color=muted]').click();true");
    assert(await until(`getComputedStyle(document.querySelector('.gm-node[data-id="${first}"] .gm-face')).backgroundColor==='rgb(92, 92, 98)'`));
    assert.equal(await page.js(`getComputedStyle(document.querySelector('.gm-node[data-id="${first}"] .gm-count')).color`), 'rgb(255, 255, 255)', 'Graphite spheres use white count text in the canvas theme');
    await page.js("(()=>{const h=document.querySelector('.gm-color-hex');h.value='#8964ad';h.dispatchEvent(new Event('change'));return true;})()");
    assert(await until(`document.querySelector('.gm-node[data-id="${first}"]').dataset.color==='#8964ad'`));
    await page.js("document.querySelector('.gm-goal-colors > button').click();true");
    await page.js("document.querySelector('.gm-art-tool[data-tool=pen]').click();true");
    await page.js("document.querySelector('.gm-pen-color').click();true");
    assert.equal(await page.js("document.querySelector('.gm-goal-colors').getAttribute('aria-label')"), 'Pen');
    assert.equal(await page.js("document.querySelectorAll('.gm-goal-colors .gm-ink-swatch').length"), 6);
    assert(await page.js("(()=>{const r=document.querySelector('.gm-goal-colors').getBoundingClientRect();return r.width<=240&&r.height<=240&&r.top>0;})()"),'compact pen panel, no inherited bottom anchor');
    assert(await page.js("!!document.querySelector('.gm-goal-colors input[type=color]') && !!document.querySelector('.gm-color-hex')"));
    assert.equal(await page.js("document.querySelector('.gm-goal-colors input[type=color]').value"), '#5c5c62', 'picker uses the canvas gray, including in dark app chrome');
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(out, 'packaged-canvas.png'), Buffer.from(data, 'base64'));
    assert(!/\[renderer:(error|warning)\]/.test(output), output);
    const result = { app, version, nodes: 9, connector: 'structured', background: 'plain', colors: 'presets, native picker, hex, persisted goal sphere and attachment dots, default gray and custom connector color', opacity: { normal: 0.6, selected: 1 }, lockedSphereMasksCrossing: true, errors: [] };
    await fs.writeFile(path.join(out, 'packaged-smoke.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally {
    page?.close(); child?.kill('SIGTERM');
    await fs.writeFile(path.join(out, 'packaged-app.log'), output);
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    await fs.rm(scratch, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
