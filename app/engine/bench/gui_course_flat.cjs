'use strict';
// Existing simulation contracts render without the old anatomy/isometric assets.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {launch}=require('./gui_cdp');
(async()=>{
  const out=path.resolve('bench/results/gui-course-flat');await fs.mkdir(out,{recursive:true});
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'integra-flat-'));
  const vault=path.join(base,'vault'),profile=path.join(base,'profile');await fs.mkdir(vault);await fs.mkdir(profile);await fs.writeFile(path.join(vault,'Welcome.md'),'# Diagrams');
  const specs=[
    {kind:'balance',left:6,leftArm:2,right:'w',rightArm:'d',unit:'kg',leftLabel:'Left mass',rightLabel:'Right mass',
      inputs:[{name:'w',label:'Right mass',unit:'kg',min:0,max:12,value:3,step:1},{name:'d',label:'Right distance',min:1,max:6,value:4,step:1}]},
    {kind:'tank',level:'v',capacity:100,label:'Water volume',inputs:[{name:'v',label:'Volume',min:0,max:100,value:50,step:1}]},
    {kind:'plot',x:{min:-3,max:3,label:'x'},y:{min:0,max:9,label:'y'},curves:[{formula:'x^2',label:'Square'}]},
    {kind:'timeline',from:0,to:10,events:[{at:1,label:'Observation'},{at:5,label:'Experiment'},{at:9,label:'Revision'}]},
    {kind:'cycle',stations:[{label:'Evaporation'},{label:'Condensation'},{label:'Precipitation'}]},
    {kind:'tree',from:0,to:10,nodes:[{key:'a',label:'Ancestor',parent:null,at:0,end:4},{key:'b',label:'Lineage B',parent:'a',at:4},{key:'c',label:'Lineage C',parent:'a',at:4}]},
    {kind:'strata',unit:'m',layers:[{label:'Shale',thickness:3},{label:'Sandstone',thickness:5},{label:'Limestone',thickness:2}]},
  ].map(s=>({...s,title:s.kind,caption:'The diagram represents the named quantities directly.'}));
  const problemFigure={...specs[0],derived:[{name:'turn',formula:'w*d'}],readouts:[{label:'Computed turn',value:'turn'}]};
  const graphFigure={...specs[2],marker:2,derived:[{name:'height',formula:'4'}],readouts:[{label:'Computed height',value:'height'}]};
  const problems=[
    {type:'check',question:{type:'numeric',prompt:'Calculate right mass times distance.',figure:problemFigure,answer:12,explanation:'3 times 4 is 12.'}},
    {type:'check',question:{type:'read',prompt:'Read the curve height at the marked x value.',figure:graphFigure,ask:'height',explanation:'The curve is at height 4.'}},
  ];
  const course={title:'Legacy data, clear diagrams',units:[{title:'Figures',items:[{kind:'lesson',title:'Diagrams',steps:[...specs.map(figure=>({type:'figure',figure})),...problems]}]}]};
  const file=path.join(base,'figures.integracourse');await fs.writeFile(file,JSON.stringify(course));
  const engine=path.join(base,'engine.sh');await fs.writeFile(engine,`#!/bin/sh\nexec "${path.resolve('.venv/bin/python')}" "${path.resolve('runtime.py')}" "$@"\n`,{mode:0o755});
  let app;
  try{
    app=await launch('flat',{vault,profile,engine,out,openGoals:true,demo:false,answers:{open:file}});
    await app.clickText('.cs .gh-new','Open a course file');assert.ok(await app.until("document.querySelector('.ch-title')?.textContent==='Legacy data, clear diagrams'"));
    await app.page.js("document.querySelector('.ch-go').click();true");
    for(const [i,spec] of specs.entries()){
      assert.ok(await app.until(`document.querySelector('.cl:not([hidden]) .cf-corner.is-title')?.textContent==='${spec.kind}'`));
      assert.ok(await app.page.js("!!document.querySelector('.cl:not([hidden]) .cf-flat-svg') && !document.querySelector('.cl:not([hidden]) .iso-svg, .cl:not([hidden]) .iso-halo')"),'legacy course uses flat subject-specific art');
      if(spec.kind==='balance') {
        const labels=await app.page.js("document.querySelector('.cl:not([hidden]) .cf-flat-svg').textContent");
        assert.match(labels,/Left mass: 6 kg/);assert.match(labels,/Right mass: 3 kg/);
        assert.match(labels,/2 notches from pivot/);assert.match(labels,/4 notches from pivot/);
        // Distances share a fixed scale: changing the right distance leaves the left arm unchanged.
        const arm=()=>app.page.js("(()=>{const s=document.querySelector('.cl:not([hidden]) .cf-flat-svg'),p=s.querySelector('.cf-flat-joint[data-side=left]');return Math.hypot(Number(p.getAttribute('cx'))-300,Number(p.getAttribute('cy'))-115)})()");
        const before=await arm();
        await app.page.js("(()=>{const d=document.querySelectorAll('.cl:not([hidden]) .cf-range')[1];d.value=6;d.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
        await app.shot('balance-distance-changed');assert.ok(Math.abs(await arm()-before)<.01);
        await app.page.js("(()=>{const d=document.querySelectorAll('.cl:not([hidden]) .cf-range')[1];d.value=4;d.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
      }
      await app.shot(`${spec.kind}-page`);
      const clip=await app.page.js("(()=>{const r=document.querySelector('.cl:not([hidden]) .cf-stage').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()");
      const shot=await app.page.send('Page.captureScreenshot',{format:'png',clip});await fs.writeFile(path.join(out,`${spec.kind}.png`),Buffer.from(shot.data,'base64'));
      if(i<specs.length-1)await app.clickText('.cl:not([hidden]) .cl-go','Continue');
    }
    await app.clickText('.cl:not([hidden]) .cl-go','Continue');
    assert.ok(await app.until("!!document.querySelector('.cl:not([hidden]) .cq.is-numeric')"));
    assert.equal(await app.page.js("document.querySelector('.cl:not([hidden]) .cf-corner.is-readout').textContent"),'','calculation result is not displayed');
    assert.match(await app.page.js("document.querySelector('.cl:not([hidden]) .cf-flat-svg').textContent"),/Right mass: 3 kg/,'necessary givens remain');
    await app.page.js("(()=>{const i=document.querySelector('.cl:not([hidden]) .cq-input');i.value=12;i.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
    await app.clickText('.cl:not([hidden]) .cl-go','Check');assert.ok(await app.until("!!document.querySelector('.cl:not([hidden]) .cq-feedback.is-right')"));
    await app.clickText('.cl:not([hidden]) .cl-go','Continue');
    assert.ok(await app.until("!!document.querySelector('.cl:not([hidden]) .cq.is-read')"));
    assert.equal(await app.page.js("document.querySelector('.cl:not([hidden]) .cf-corner.is-readout').textContent"),'');
    assert.ok(await app.page.js("(()=>{const s=document.querySelector('.cl:not([hidden]) .cf-flat-svg');return s.querySelector('.cf-curves path')&&s.textContent.includes('x')&&s.textContent.includes('y')})()"),'reading keeps the graph and axes');
    await app.page.js("(()=>{const i=document.querySelector('.cl:not([hidden]) .cq-input');i.value=4;i.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
    await app.clickText('.cl:not([hidden]) .cl-go','Check');assert.ok(await app.until("!!document.querySelector('.cl:not([hidden]) .cq-feedback.is-right')"));
    assert.deepEqual(app.errors(),[]);console.log('PASS: seven flat diagrams, concealed calculation results, graph reading and offline marking');
  }finally{app?.page?.close();app?.main?.close();try{process.kill(-app.child.pid)}catch{}await fs.rm(base,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
