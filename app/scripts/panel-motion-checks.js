'use strict';
// Exercise actual animated frames, including reversals, rather than testing only endpoints.
const assert = require('node:assert/strict');
module.exports = async ({ apply, run, evaluate, pause }) => {
  const results = [];
  for (const layout of ['', 'mirrored', 'floating', 'studio']) {
    await apply('oxblood', false, layout);
    await run(`document.documentElement.dataset.motion='full';
      for(const panel of document.querySelectorAll('.body-row > .panel')) {
        panel.dataset.open='true';
        const stress=document.createElement('div');stress.className='motion-fixture';
        for(let i=0;i<160;i++){const line=document.createElement('p');line.textContent='A longer line of panel content to check wrapping during motion '+i;stress.append(line)}
        panel.querySelector('.panel-scroll')?.append(stress);
      }`);
    await pause(250);
    for (const id of ['panel-left', 'panel-right']) {
      await run(`document.getElementById('${id}').dataset.open='true'`); await pause(220);
      const sample = (open, reverse = false) => evaluate(`new Promise(resolve => {
        const panel = document.getElementById('${id}');
        const scroller = document.querySelector('#editor-host .cm-scroller');
        const content = scroller.querySelector('.cm-content');
        const frames = [];
        let start, reversed = false;
        const tick = now => {
          start ??= now;
          const elapsed = now - start;
          const pane = scroller.getBoundingClientRect();
          const text = content.getBoundingClientRect();
          const before = scroller.querySelector('.cm-gutters-before')?.getBoundingClientRect().width || 0;
          const after = scroller.querySelector('.cm-gutters-after')?.getBoundingClientRect().width || 0;
          const style = getComputedStyle(content);
          const available = pane.width - before - after;
          const width = Math.min(available, parseFloat(style.maxWidth) || Infinity);
          frames.push({ elapsed, panel: panel.getBoundingClientRect().width, opacity: Number(getComputedStyle(panel).opacity),
            text: text.width, font: style.fontSize, widthError: text.width - width,
            positionError: text.left - (pane.left + before + (available - width) / 2) });
          if (frames.length === 1) panel.dataset.open = '${open}';
          if (${reverse} && elapsed >= 55 && !reversed) { panel.dataset.open = 'true'; reversed = true; }
          if (elapsed < 320) requestAnimationFrame(tick); else resolve(frames);
        };
        requestAnimationFrame(tick);
      })`);
      const closing = await sample(false);
      const opening = await sample(true);
      const reversing = await sample(false, true);
      for (const [motion, frames] of Object.entries({ closing, opening, reversing })) {
        const label = `${layout || 'classic'}/${id}/${motion}`;
        assert.ok(frames.length > 3, `${label}: sampled animation frames`);
        assert.ok(frames.every(f => Math.abs(f.widthError) < 1 && Math.abs(f.positionError) < 1), `${label}: text follows its pane every frame`);
        assert.ok(frames.every(f => f.font === frames[0].font), `${label}: font size stays constant`);
        if (layout !== 'studio') {
          const min = Math.min(...frames.map(f => f.panel)), max = Math.max(...frames.map(f => f.panel));
          assert.ok(frames.some(f => f.panel > min + 2 && f.panel < max - 2), `${label}: panel slides through intermediate widths`);
        }
      }
      if (layout === 'studio') {
        assert.ok(closing.some(f => f.opacity > 0.05 && f.opacity < 0.95), 'Studio drawers fade');
        assert.ok(closing.every(f => f.panel === closing[0].panel && f.text === closing[0].text), 'Studio drawers keep their width and leave the text in place');
      }
      const gaps=closing.slice(1).map((f,i)=>f.elapsed-closing[i].elapsed).sort((a,b)=>a-b);
      results.push({layout:layout||'classic',panel:id,p95FrameMs:Math.round(gaps[Math.floor((gaps.length-1)*.95)]),maxFrameMs:Math.round(gaps.at(-1))});
    }
    await run(`document.querySelectorAll('.motion-fixture').forEach(n=>n.remove());document.documentElement.dataset.motion='off'`);
  }
  await apply('oxblood',false);
  console.log('Panel motion frames:',JSON.stringify(results));
};
