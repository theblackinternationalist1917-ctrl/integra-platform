'use strict';
const assert = require('node:assert/strict');

// Called inside the isolated Electron circuit smoke; these are real DOM/Web Animations.
module.exports = async function treeMotionCheck({ evaluate, run, command, apply }) {
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await run(`
    const {Tree}=await import('./js/tree.js');
    window.motionHost=document.createElement('nav');motionHost.className='tree';
    Object.assign(motionHost.style,{position:'fixed',left:'12px',top:'70px',width:'300px',zIndex:'999'});
    document.body.append(motionHost);
    window.motionTree=new Tree(motionHost,{onOpen:()=>{},onOpenFile:()=>{},onFolder:()=>{}});
    window.motionBase=[{path:'Existing.md',name:'Existing.md',kind:'file',editable:true}];
    window.motionNew=[...motionBase,{path:'Motion.md',name:'Motion.md',kind:'file',editable:true},
      {path:'Motion folder',name:'Motion folder',kind:'dir',children:[]}];
    window.motionAnimations=()=>motionHost.getAnimations({subtree:true}).filter(a=>a.id.startsWith('tree-create:'));
    document.documentElement.dataset.motion='auto';
  `);
  for (const layout of ['', 'mirrored', 'floating', 'studio']) for (const style of ['', 'compact', 'cards', 'panels', 'circuit']) {
    await apply('', true, layout);
    await run(`await (await import('./js/looks.js')).setTreeStyle(${JSON.stringify(style)},window.integra.prefs);
      motionTree.resetMotion();motionTree.setNodes(motionBase);`);
    assert.equal(await evaluate('motionAnimations().length'), 0, 'initial listing stays still');
    await run('motionTree.setNodes(motionNew)');
    const effects = await evaluate(`motionAnimations().map(a=>({id:a.id,
      path:a.effect.target.closest('.row').dataset.path,keys:Object.keys(a.effect.getKeyframes()[0])}))`);
    assert.deepEqual([...new Set(effects.map(e => e.path))].sort(), ['Motion folder', 'Motion.md']);
    const kind = style || 'list';
    assert.ok(effects.every(e => e.id.endsWith(':' + kind)), 'motion matches the tree option');
    assert.ok(effects.some(e => e.keys.includes(style === 'circuit' ? 'strokeDashoffset' : style === 'panels' ? 'clipPath' : 'transform')));
    await run('await new Promise(resolve=>setTimeout(resolve,70));motionTree.setNodes(motionNew)');
    assert.ok(await evaluate('motionAnimations().every(a=>a.currentTime>=55)'), 'refresh continues the original timeline');
  }
  await run('await new Promise(resolve=>setTimeout(resolve,550));motionTree.setSort("name-desc")');
  assert.equal(await evaluate('motionAnimations().length'), 0, 'sorting does not replay finished entrances');
  await run(`motionTree.resetMotion();motionTree.setNodes(motionBase);
    motionTree.setNodes([...motionBase,...Array.from({length:10},(_,i)=>({path:'Batch '+i+'.md',name:'Batch '+i+'.md',kind:'file'}))]);`);
  assert.equal(await evaluate('motionAnimations().length'), 0, 'large imports stay still');
  await run('motionTree.resetMotion();motionTree.setNodes(motionNew)');
  assert.equal(await evaluate('motionAnimations().length'), 0, 'vault and visibility resets stay still');
  await run(`motionTree.setPinned({own:[]});motionTree.setPinned({own:[{path:'Existing.md',title:'New bookmark'}]})`);
  assert.ok(await evaluate('motionAnimations().some(a=>a.id.includes("bookmark:Existing.md"))'), 'new bookmarks animate');
  await run(`motionTree.setPinned({own:[{group:'new-group',name:'New group',open:true,items:[]}]})`);
  assert.ok(await evaluate('motionAnimations().some(a=>a.id.includes("group:new-group"))'), 'new bookmark folders animate');
  await run(`document.documentElement.dataset.motion='off';motionTree.resetMotion();motionTree.setNodes(motionBase);motionTree.setNodes(motionNew)`);
  assert.equal(await evaluate('motionAnimations().length'), 0, 'app motion preference is respected');
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await run(`document.documentElement.dataset.motion='auto';motionTree.resetMotion();motionTree.setNodes(motionBase);motionTree.setNodes(motionNew)`);
  assert.equal(await evaluate('motionAnimations().length'), 0, 'system reduced motion is respected');
  await run(`motionTree.resetMotion();motionHost.remove();document.documentElement.dataset.motion='off'`);
  await command('Emulation.setEmulatedMedia', { features: [] });
  console.log('Creation motion passed: notes, folders and bookmarks; five styles × four layouts; no replay on refresh, sort, reset or large import; reduced motion.');
};
