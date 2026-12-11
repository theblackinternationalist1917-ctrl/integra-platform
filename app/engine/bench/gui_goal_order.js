'use strict';
/* Does a Ctrl-stroke write the sequence in the real app?
 *
 * Goals are seeded straight into the store, so this journey has no shape placements, no drawer and no
 * reveal pan: the canvas is opened, fitted, and stroked. That narrowness is the point — the wider
 * journey's own placement steps move the map under the pointer, and a gate that cannot aim is not
 * measuring the thing it names. The three readings: a Ctrl-stroke right-to-left through three goals
 * leaves them in the order of penetration, it writes no sketch, and the same stroke without Ctrl
 * leaves the order exactly as it was.
 *
 * The modifier is Cmd, which is what makes this gateable: a Cmd+press is a plain left press with the
 * meta bit, delivered to the app exactly as a hand delivers it. HISTORY, worth keeping: the gesture
 * was Ctrl first, and on macOS Ctrl+click is translated into a SECONDARY click — the ink layer refused
 * it, the guard ate the context menu, and the gesture did nothing. CDP cannot tell that case apart
 * (it rewrites a secondary press back into a left one), so this journey stayed green through it; only
 * the owner's own hand found it. Never move this gesture back onto a modifier the OS rewrites. */
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const HARNESS = path.resolve(__dirname, '..'), GUI = '/Users/anonymous/Documents/Integra GUI';
const { launch, delay } = require(path.join(HARNESS, 'bench/gui_cdp.js'));
const { GoalStore } = require(path.join(GUI, 'src/main/goals/store'));

(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-ctrlorder-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  await fs.mkdir(profile); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Ctrl order\n');
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: 'http://localhost:9/v1', model: 'synthetic-demo', verifier: 'rules' } } }));
  const engine = path.join(scratch, 'engine.sh'), keychain = path.join(scratch, 'test.keychain-db');
  await fs.writeFile(engine, `#!/bin/sh\nexec "${path.join(HARNESS, '.venv/bin/python')}" "${path.join(HARNESS, 'runtime.py')}" "$@"\n`, { mode: 0o755 });
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  const store = new GoalStore(profile);
  let saved = await store.save({ title: 'Ctrl order', mode: 'manual', children: [{ id: 'root', title: 'Sequence', ordered: false, children: [
    { id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }] }],
    canvas: { positions: { a: { x: 300, y: 260 }, b: { x: 700, y: 260 }, c: { x: 1100, y: 260 } }, links: [] } });
  const steps = p => p.children[0].children;
  // Store-generated IDs are the identity of the saved nodes, so seed geometry against those IDs.
  saved.canvas = { positions: Object.fromEntries(steps(saved).map((n, i) => [n.id, { x: 500, y: 220 + i * 280 }])), links: [] };
  saved.canvas.positions[saved.children[0].id] = { x: 120, y: 500 };
  saved = await store.save(saved);
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'goals/plans', saved.id + '.json'), 'utf8'));
  let app;
  try {
    app = await launch('ctrl-order', { openGoals: true, profile, vault, engine, keychain, out: scratch });
    assert(await app.until("!!document.querySelector('.gh-card')"));
    await app.clickText('.gh-card', 'Ctrl order');
    assert(await app.until("document.querySelectorAll('.gm-node').length===4", 8000), 'three goals on the canvas');
    const { js, send } = app.page;
    // The auto-layout can put the third goal below the window: Fit, as a person would, before aiming.
    await js("document.querySelector('.gm-tool[title=\"Fit the plan in view\"]')?.click();true"); await delay(700);
    const rect = sel => js(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    const mouse = (type, p, extra = {}) => send('Input.dispatchMouseEvent', { type, ...p, button: 'left', ...extra });
    const on = async id => { const at = await rect(`.gm-node[data-id="${id}"] .gm-medal`);
      const what = await js(`(()=>{const e=document.elementFromPoint(${at.x},${at.y});return e&&e.closest('.gm-node')?e.closest('.gm-node').dataset.id:'none';})()`);
      assert.equal(what, id, `the press point reaches goal ${id} (saw ${what} at ${JSON.stringify(at)})`); return at; };
    const seeded = steps(await disk()).map(n => n.id);
    console.log('order before:', seeded.join(','));
    const [gA, gB, gC] = seeded;
    // Fit must work in the actual canvas, below its toolbar. Never compensate for a broken Fit
    // with synthetic wheel events: an off-screen target should fail this journey at the source.
    const visible = await js(`(()=>{const v=document.querySelector('.gm-viewport').getBoundingClientRect();
      const bar=document.querySelector('.gm-artbar').getBoundingClientRect();
      return ${JSON.stringify(seeded)}.every(id=>{const r=document.querySelector('.gm-node[data-id="'+id+'"] .gm-medal').getBoundingClientRect();
        return r.left>=v.left && r.right<=v.right && r.top>=bar.bottom && r.bottom<=v.bottom;});})()`);
    assert(visible, 'Fit places every goal inside the canvas below the toolbar');
    // The canvas opens with Select in hand; the sequence is a Pen gesture, so pick the Pen first.
    await js("document.querySelector('.gm-art-tool[data-tool=\"pen\"]').click(); true");
    assert.equal(await js("document.querySelector('.gm-art-tool[data-tool=\"pen\"]').getAttribute('aria-pressed')"), 'true', 'the Pen is in hand');
    // Right to left, Ctrl held the whole way: c, then b, then a — through b on the way past.
    const pC = await on(gC), pB = await on(gB), pA = await on(gA);
    // Cmd, and that is the point: a Cmd+press is a plain LEFT press carrying the meta bit (4), which
    // is exactly what a hand delivers — no secondary-click translation for CDP to normalise away, so
    // a green run below does gate the real gesture. Ctrl could not be gated this way: macOS turns
    // Ctrl+click into a secondary click, and CDP rewrites a secondary press back into a left one, so
    // the two are indistinguishable and the journey passed even when the app refused the gesture.
    await app.main.js("(()=>{const w=process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html'));w.show();w.focus();return true;})()");
    await send('Page.bringToFront');
    assert(await app.until('document.hasFocus()'),'canvas window focused');
    await mouse('mouseMoved',pC);
    const SEQ = { button: 'left', buttons: 1, modifiers: 4 };
    await mouse('mousePressed', pC, { ...SEQ, clickCount: 1 });
    await mouse('mouseMoved', { x: (pC.x + pB.x) / 2, y: pC.y }, SEQ);
    await mouse('mouseMoved', pB, SEQ);
    await mouse('mouseMoved', { x: (pB.x + pA.x) / 2, y: pB.y }, SEQ);
    await mouse('mouseMoved', pA, SEQ);
    await delay(200);
    await mouse('mouseReleased', pA, { ...SEQ, clickCount: 1 });
    await delay(800);
    const written = await disk();
    console.log('order after ctrl c->b->a:', steps(written).map(n => n.id).join(','));
    // The assertion this journey was missing, and it mattered: without it the run exited 0 while the
    // app ignored Cmd entirely (links 0, drawings 0, order untouched), so a green run certified
    // nothing. A pass now has to mean the sequence was written.
    assert.deepEqual(steps(written).map(n => n.id), [gC, gB, gA],
      'a Cmd-stroke stores the goals in the order the line met them');
    assert.equal((written.canvas.links || []).length, 2, 'and leaves the connections it drew');
    assert.equal(written.children[0].ordered, true, 'Cmd enables ordering in the branch');
    assert.equal(await js(`document.querySelector('.gm-node[data-id="${gB}"]').classList.contains('is-locked')`), true,
      'the later step is actually locked in the rendered goal model');
    // One stroke, one undo: relationships and geometry come back together.
    await js("document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));true");
    await delay(500);
    const undone = await disk();
    assert.deepEqual(steps(undone).map(n=>n.id), seeded);
    assert.equal(undone.children[0].ordered, false);
    assert.equal(undone.canvas.links.length, 0);
    await js("document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,shiftKey:true,bubbles:true,cancelable:true}));true");
    await delay(500);
    assert.deepEqual(steps(await disk()).map(n=>n.id), [gC,gB,gA]);

    assert.equal((written.canvas.drawings || []).length, 0, 'and writes no sketch');
    assert.ok((written.canvas.links || []).every(l => l.style === 'curved'),
      'a Cmd-stroke stores the connector as the route between facing sides');
    // Drawn straight down between vertically stacked goals, the line has to come out straight. Read the
    // PAINTED path, because that is what the owner sees: every X on the curve must be the same.
    const painted = await js("(()=>{const el=document.querySelector('.gm-edges path.gm-link');return el?el.getAttribute('d'):'';})()");
    const xs = (painted.match(/-?[0-9]+(\.[0-9]+)?/g) || []).map(Number).filter((_, i) => i % 2 === 0);
    const span = xs.length ? Math.max(...xs) - Math.min(...xs) : -1;
    console.log('painted path:', painted);
    assert.ok(xs.length >= 4 && span < 1,
      `a straight-down Cmd-stroke is painted straight (x span ${span})`);
    // Highlighting a run of goals: with the Move tool in hand, a plain drag on empty ground selects
    // what it covers — and panning must not have been lost by that, so a middle-drag is measured too.
    const key = async (k, mods = {}) => { await js(`document.querySelector('.gm-viewport').dispatchEvent(new KeyboardEvent('keydown',Object.assign({key:${JSON.stringify(k)},bubbles:true,cancelable:true},${JSON.stringify(mods)})));true`); await delay(250); };
    await key('v');
    const viewBefore = await js("document.querySelector('.gm-canvas').style.transform");
    const from = { x: pA.x - 50, y: pA.y - 40 }, to = { x: pC.x + 50, y: pC.y + 40 };
    await mouse('mousePressed', from, { buttons: 1, clickCount: 1 });
    await mouse('mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { buttons: 1 });
    await mouse('mouseMoved', to, { buttons: 1 });
    await delay(150);
    await mouse('mouseReleased', to, { clickCount: 1 });
    await delay(400);
    const picked = await js("document.querySelectorAll('.gm-node.is-selected').length");
    console.log('the highlight selected', picked, 'of 3 goals');
    assert.equal(picked, 3, 'dragging across the goals highlights the ones it covers');
    await mouse('mousePressed', from, { buttons: 4, button: 'middle', clickCount: 1 });
    await mouse('mouseMoved', { x: from.x - 40, y: from.y - 30 }, { buttons: 4, button: 'middle' });
    await mouse('mouseReleased', { x: from.x - 40, y: from.y - 30 }, { buttons: 4, button: 'middle', clickCount: 1 });
    await delay(400);
    const viewAfter = await js("document.querySelector('.gm-canvas').style.transform");
    console.log('pan by middle-drag:', viewBefore, '->', viewAfter);
    assert.notEqual(viewAfter, viewBefore, 'a middle-drag still pans the canvas');

    // Cmd+X asks before it removes: the question names the count, and nothing goes until it is answered.
    const planIds = async () => steps(await disk()).map(n => n.id);
    await key('x', { metaKey: true });
    const question = await js("document.body.innerText.split('\\n').map(s=>s.trim()).find(t=>/^Delete /.test(t)) || ''");
    console.log('the question asked:', JSON.stringify(question));
    assert.match(question, /^Delete 3 goals/, 'Cmd+X asks first, naming how many go');
    assert.equal((await planIds()).length, 3, 'and nothing has gone while the question stands');
    const clicked = await js(`(()=>{const hit=[...document.querySelectorAll('*')].filter(n=>n.childElementCount===0&&/^Delete 3 goals/.test(n.textContent.trim())).pop();if(!hit)return 'none';hit.click();return 'clicked';})()`);
    console.log('the answer:', clicked);
    await delay(500);
    console.log('goals after the answer:', (await planIds()).length);
    assert.equal((await planIds()).length, 0, 'answering it removes the highlight');

    // Cmd+Z is what a person reaches for: the deleted branch is not on the layout stack, so it comes
    // back through the deletion's own memory.
    await key('z', { metaKey: true });
    await delay(500);
    const back = await planIds();
    console.log('goals after Cmd+Z:', back.length, back.join(','));
    assert.deepEqual(back, steps(written).map(n=>n.id), 'Cmd+Z restores the sequence present at deletion');
    await key('p');
    console.log('links:', (written.canvas.links || []).length, 'drawings:', (written.canvas.drawings || []).length);
    // Control: the same stroke without Ctrl must leave the order alone.
    const keep = steps(written).map(n => n.id);
    const plainStart=await on(gC), plainEnd=await on(gA);
    await mouse('mousePressed', plainStart, { buttons: 1, clickCount: 1 });
    await mouse('mouseMoved', plainEnd, { buttons: 1 });
    await mouse('mouseReleased', plainEnd, { clickCount: 1 });
    await delay(700);
    assert.deepEqual(steps(await disk()).map(n=>n.id), keep, 'a plain stroke leaves order unchanged');
    console.log('order after plain stroke:', steps(await disk()).map(n => n.id).join(','), '(was', keep.join(',') + ')');
    // Child-to-parent Cmd drawing used to reverse undefined points and crash midway through a save.
    const child=await on(gA), root=await on(saved.children[0].id);
    await mouse('mousePressed', child, { buttons: 1, clickCount: 1, modifiers: 4 });
    await mouse('mouseMoved', root, { buttons: 1, modifiers: 4 });
    await mouse('mouseReleased', root, { clickCount: 1, modifiers: 4 });
    await delay(600);
    const route=(await disk()).canvas.routes?.find(l=>l.from===saved.children[0].id && l.to===gA);
    assert.equal(route?.style,'curved','reverse Cmd stroke creates a valid parent-child route');
    assert.equal(route.fromAnchor,undefined,'Cmd curves attach to facing sides rather than old pen contacts');
    assert.deepEqual(app.errors(), [], 'the renderer reports no errors throughout the journey');
    console.log('ok reverse hierarchy connector saves without a renderer error');

  } finally {
    app?.page?.close(); app?.main?.close();
    if (app) try { process.kill(-app.child.pid, 'SIGTERM'); } catch {}
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    await fs.rm(scratch, { recursive: true, force: true });
  }
})().catch(e => { console.error('PROBE FAILED', e && e.message || e); process.exitCode = 1; });
