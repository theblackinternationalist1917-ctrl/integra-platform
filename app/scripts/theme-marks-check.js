'use strict';
const assert = require('node:assert/strict');

module.exports = async function themeMarksCheck({ evaluate, run, command, apply, shot }) {
  await run(`
    window.markCheckStyle=document.createElement('style');
    markCheckStyle.textContent='.atlas-toggle,.mark-pin,.bookmark-note-seal{transition:none !important}';document.head.append(markCheckStyle);
    const {bookmarkButton}=await import('./js/bookmarks.js');
    window.noteMarkFixture=bookmarkButton(()=>({path:'Purpose.md'}),{note:true});document.body.append(noteMarkFixture);
    window.markFixture=document.getElementById('general-pin');markFixture.disabled=false;
    window.starFixture=document.getElementById('toggle-atlas');
    window.markColors=()=>{
      const root=getComputedStyle(document.documentElement),mark=getComputedStyle(markFixture);
      const resolve=color=>{const p=document.createElement('span');p.style.color=color;document.body.append(p);const value=getComputedStyle(p).color;p.remove();return value};
      const note=root.getPropertyValue('--note-seal-color'),active=root.getPropertyValue('--note-seal-active');
      const star=root.getPropertyValue('--atlas-star-color'),hover=root.getPropertyValue('--atlas-star-hover');
      return {note:mark.color,logo:getComputedStyle(markFixture.querySelector('.logo')).backgroundColor,
        quick:getComputedStyle(noteMarkFixture).color,star:getComputedStyle(starFixture).color,
        expectedNote:resolve(note&&!/^(classic|graphite|oxblood|lysios)|^circuit$/.test(document.documentElement.dataset.theme||'classic')?'color-mix(in srgb, '+note+' '+(root.getPropertyValue('--seal-mix')||'58%')+', #000)':note||mark.getPropertyValue('--statusbar-mark')||mark.getPropertyValue('--faint')),
        expectedActive:resolve(active||mark.getPropertyValue('--statusbar-pinned')||mark.getPropertyValue('--accent')),
        expectedQuick:resolve(note||root.getPropertyValue('--faint')),
        expectedStar:resolve(star||'#bd2636'),expectedHover:resolve(hover||root.getPropertyValue('--heading'))};
    };
  `);
  const force = async (selector, on) => {
    const { root } = await command('DOM.getDocument');
    const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector });
    await command('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on ? ['hover'] : [] });
    await run('await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  };
  const themes = await evaluate(`(await import('./js/looks.js')).THEMES.map(t=>t.id)`);
  for (const theme of themes) for (const dark of [false, true]) {
    await apply(theme, dark, '');
    await run(`markFixture.classList.remove('is-pinned');noteMarkFixture.classList.remove('is-pinned');starFixture.classList.remove('is-on');await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    let colors = await evaluate('markColors()');
    assert.equal(colors.note, colors.expectedNote, 'document bookmark follows its theme');
    assert.equal(colors.logo, colors.note, 'masked Integra logo inherits the bookmark color');
    assert.equal(colors.quick, colors.expectedQuick, 'quick-note seal follows its theme');
    assert.equal(colors.star, colors.expectedStar, 'Atlas star follows its theme');
    if (theme.startsWith('graphite')) { assert.equal(colors.note, 'rgb(255, 255, 255)'); assert.equal(colors.star, 'rgb(189, 38, 54)'); }
    if (theme.startsWith('parchment')) { assert.equal(colors.star, 'rgb(216, 188, 128)'); }
    await run(`markFixture.classList.add('is-pinned');noteMarkFixture.classList.add('is-pinned');starFixture.classList.add('is-on');await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    colors = await evaluate('markColors()');
    assert.equal(colors.note, colors.expectedActive, 'pinned document retains its theme');
    assert.equal(colors.star, colors.expectedStar, 'active Atlas retains its theme');
    await force('#toggle-atlas', true); colors = await evaluate('markColors()');
    assert.equal(colors.star, colors.expectedHover, 'Atlas hover retains its theme');
    await force('#toggle-atlas', false);
    if (dark && ['graphite', 'parchment', 'circuit-noir'].includes(theme)) await shot(theme + '-marks');
  }
  await run('noteMarkFixture.remove();markCheckStyle.remove();starFixture.classList.remove("is-on")');
  console.log('Theme marks passed: document and quick-note seals, pinned state, Atlas idle/active/hover, 13 themes × light/dark, unchanged Classic and Graphite star.');
};
