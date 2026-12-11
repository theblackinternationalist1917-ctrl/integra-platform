'use strict';
// Play every generated lesson and set in a fresh app, with inference unavailable.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {launch,delay}=require('./gui_cdp');
(async()=>{
  const file=path.resolve(process.argv[2]),out=path.resolve(process.argv[3]);await fs.mkdir(out,{recursive:true});
  const course=JSON.parse(await fs.readFile(file,'utf8')),base=await fs.mkdtemp(path.join(os.tmpdir(),'integra-course-offline-'));
  const vault=path.join(base,'vault'),profile=path.join(base,'profile');await fs.mkdir(vault);await fs.mkdir(profile);
  await fs.writeFile(path.join(vault,'Welcome.md'),'# Offline course verification\n');
  await fs.writeFile(path.join(profile,'state.json'),JSON.stringify({recentVaults:[vault],prefs:{assistant:{provider:'openai-compatible',model:'no-model',base_url:'http://127.0.0.1:9/v1',key_env:'OFFLINE_TEST_API_KEY',verifier:'rules'}}}));
  const engine=path.join(base,'engine.sh');await fs.writeFile(engine,`#!/bin/sh\nexec "${path.resolve('.venv/bin/python')}" "${path.resolve('runtime.py')}" "$@"\n`,{mode:0o755});
  let app;const report={ok:false,lessons:0,sets:0,checks:0,visuals:[],offline:true};
  try{
    app=await launch('course-e2e',{vault,profile,engine,keychain:path.join(base,'unused.keychain-db'),out,demo:false,openGoals:true,answers:{open:file}});
    const {js,send}=app.page;
    await send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await js("document.querySelector('.goals-split-close')?.click();true");
    await app.clickText('.cs .gh-new','Open a course file');assert.ok(await app.until(`document.querySelector('.ch-title')?.textContent===${JSON.stringify(course.title)}`));
    await app.shot('00-imported-course');await js("document.querySelector('.ch-go').click();true");
    const items=course.units.flatMap(u=>u.items);let sequence=0;
    const answer=async(scope,q)=>{
      assert.ok(['choice','numeric','read'].includes(q.type),'this compact-course playback uses choice and numeric questions');
      await js(`(()=>{const r=document.querySelector(${JSON.stringify(scope)});${q.type==='choice'?`r.querySelectorAll('.cq-choice')[${q.answer}].click();`:`const i=r.querySelector('.cq-input');i.value=${JSON.stringify(String(q.answer))};i.dispatchEvent(new Event('input',{bubbles:true}));`}return true})()`);
    };
    for(const [index,item] of items.entries()){
      const scope=item.kind==='lesson'?'.cl:not(.cp):not([hidden])':'.cp:not([hidden])';
      assert.ok(await app.until(`document.querySelector(${JSON.stringify(scope+' .cl-title')})?.textContent===${JSON.stringify(item.title)}`));
      if(item.kind==='lesson'){
        for(const [stepIndex,step] of item.steps.entries()){
          assert.ok(await app.until(`document.querySelector(${JSON.stringify(scope+' .cl-count')})?.textContent===${JSON.stringify(`${stepIndex+1} of ${item.steps.length}`)}`));
          if(step.visual){
            const spec=step.visual;assert.ok(await app.until(`!!document.querySelector(${JSON.stringify(scope+' .cv.is-'+spec.kind)})`));
            if(['diagram','function','geometry','molecule','music','chart','map'].includes(spec.kind))assert.ok(await app.until(`!!document.querySelector(${JSON.stringify(scope+' .cv svg')})`));
            await delay(700);await app.shot(`${String(++sequence).padStart(2,'0')}-${item.id}-${spec.kind}`);
            const text=await js(`document.querySelector(${JSON.stringify(scope+' .cv')}).textContent`);
            assert.ok(!/could not be (drawn|rendered)|unable to render/i.test(text));
            const clipping=await js(`(()=>{const root=document.querySelector(${JSON.stringify(scope+' .cv')});return [...root.querySelectorAll('svg')].flatMap(s=>{const v=s.viewBox.baseVal;return [...s.querySelectorAll('text')].filter(t=>{if(!t.getScreenCTM()||!s.getScreenCTM())return false;const b=t.getBBox(),m=s.getScreenCTM().inverse().multiply(t.getScreenCTM());return [[b.x,b.y],[b.x+b.width,b.y+b.height]].some(([x,y])=>{const p=new DOMPoint(x,y).matrixTransform(m);return p.x<v.x-2||p.x>v.x+v.width+2||p.y<v.y-2||p.y>v.y+v.height+2})}).map(t=>t.textContent)})})()`);
            report.visuals.push({item:item.id,kind:spec.kind,library:spec.library,clippedText:clipping});assert.deepEqual(clipping,[]);
          }
          if(step.type==='check'){
            await answer(scope,step.question);await app.clickText(scope+' .cl-go','Check');
            assert.ok(await app.until(`!!document.querySelector(${JSON.stringify(scope+' .cq-feedback.is-right')})`));report.checks++;
          }
          assert.ok(await app.clickText(scope+' .cl-go',stepIndex===item.steps.length-1?'Finish':'Continue'));
        }
        assert.ok(await app.until(`!!document.querySelector(${JSON.stringify(scope+' .cl-done')})`));report.lessons++;
      }else{
        for(const [qIndex,q] of item.questions.entries()){
          assert.ok(await app.until(`document.querySelector(${JSON.stringify(scope+' .cl-check-k')})?.textContent===${JSON.stringify(`Question ${qIndex+1} of ${item.questions.length}`)}`));
          await answer(scope,q);await app.clickText(scope+' .cl-go',qIndex===item.questions.length-1?'Hand in':'Next');
        }
        assert.ok(await app.until(`!!document.querySelector(${JSON.stringify(scope+' .cp-score.is-pass')})`));
        assert.equal(await js(`document.querySelectorAll(${JSON.stringify(scope+' .cp-item.is-right')}).length`),item.questions.length);report.sets++;
        await app.shot(`${String(++sequence).padStart(2,'0')}-${item.id}-passed`);
      }
      await app.clickText(scope+' .cl-go',index<items.length-1?'Next:':'Back to the course');
    }
    assert.ok(await app.until("document.querySelectorAll('.ch-item.is-done').length>0"));
    const progress=JSON.parse(await fs.readFile(path.join(profile,'goals','progress',course.id+'.json'),'utf8'));
    assert.equal(Object.values(progress.lessons).filter(l=>l.done).length,report.lessons);
    assert.equal(Object.values(progress.practice).filter(p=>p.passed).length,report.sets);
    assert.deepEqual(app.errors(),[]);report.ok=true;await app.shot('99-completed-course');
    console.log(JSON.stringify(report));
  }finally{
    await fs.writeFile(path.join(out,'playback-report.json'),JSON.stringify(report,null,2));
    app?.page?.close();app?.main?.close();try{process.kill(-app.child.pid)}catch{}
    await fs.rm(base,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
