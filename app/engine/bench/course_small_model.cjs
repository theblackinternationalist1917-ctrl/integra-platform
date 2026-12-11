'use strict';
// Exercise the production host orchestrator and v2 engine with a real downloaded model.
// node bench/course_small_model.cjs --model-file /path/model.gguf [--out /path/evidence]
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const GUI = path.resolve(__dirname, '../../Integra GUI');
const { EngineClient } = require(path.join(GUI, 'src/main/engineClient'));
const { CourseStore } = require(path.join(GUI, 'src/main/goals/courses'));
const { courseStudio } = require(path.join(GUI, 'src/main/goals/courseStudio'));
const { TaskIdentity } = require(path.join(GUI, 'src/main/taskIdentity'));
const arg = name => process.argv[process.argv.indexOf(name) + 1];
(async () => {
  // --remote-chutes: the private Qwen endpoint (needs CHUTES_API_KEY, an invocation key); otherwise a downloaded model.
  const remote = process.argv.includes('--remote-chutes');
  if (!remote && !process.argv.includes('--model-file')) throw new Error('Give --model-file or --remote-chutes');
  const modelFile = remote ? 'remote-chutes' : path.resolve(arg('--model-file'));
  const scenario = process.argv.includes('--case') ? JSON.parse(await fs.readFile(path.resolve(arg('--case')), 'utf8')) : null;
  const out = process.argv.includes('--out') ? path.resolve(arg('--out')) : path.join(__dirname, 'results/course-small-model');
  await fs.mkdir(out, { recursive: true });
  const resume = process.argv.includes('--resume') ? JSON.parse(await fs.readFile(path.resolve(arg('--resume')), 'utf8')) : null;
  const base = resume?.base || await fs.mkdtemp(path.join(os.tmpdir(), 'integra-small-course-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root, { recursive: true });
  const started = Date.now(), events = [], calls = []; let previousNote='';
  const note = text => { if(text===previousNote)return;previousNote=text;console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${text}`); };
  const client = new EngineClient([path.resolve(__dirname, '../.venv/bin/python'), path.resolve(__dirname, '../runtime.py')], {
    timeout: 600000, onEvent: event => { if (event.type === 'accounting') events.push(event); },
    env: { INTEGRA_KEYCHAIN: path.join(base, 'unused.keychain-db'), ...(remote ? { CHUTES_API_KEY: process.env.CHUTES_API_KEY } : {}) },
  });
  try {
    await client.hello();
    const settings = remote
      ? { provider: 'openai-compatible', base_url: 'https://afrophoenix1952-huihui-ai-deepseek-r1-distill-qwen-32b-abl.chutes.ai/v1',
          key_env: 'CHUTES_API_KEY', model: 'huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated', verifier: 'rules', timeout: 300 }
      : { provider: 'local', model: path.basename(modelFile), local_model_path: modelFile, verifier: 'rules' };
    const { session_id } = await client.request('session.open', { vault: root, settings, capabilities: ['vault.search', 'vault.read', 'vault.apply'] });
    const engine = { generation: 0, identity: new TaskIdentity(path.join(base, 'tasks')), settings: async () => ({ settings }),
      localModels: { pathOf: () => modelFile }, request: async (op, msg, options) => {
        const row={op,inputChars:JSON.stringify(msg).length,startedAtMs:Date.now()-started};calls.push(row);note(op);
        try {
          const result=await client.request(op,{...msg,session_id},options);
          row.elapsedMs=Date.now()-started-row.startedAtMs;row.ok=true;
          await fs.appendFile(path.join(out,'trace.jsonl'),JSON.stringify({op,input:msg,result})+'\n');return result;
        } catch(error) {row.elapsedMs=Date.now()-started-row.startedAtMs;row.ok=false;row.error=error.message;throw error;}
      } };
    const store = new CourseStore(base);
    const make = () => courseStudio({ engine, store, vault: { root, isOpen: true, generation: 0 }, material: async () => scenario?.sources || [{
      name: 'Counting notes', text: 'Counting means matching one number to each object, in order. The final number is the total. Two pairs contain four objects. Addition combines groups: two objects plus two objects equals four objects. Adding zero leaves the number unchanged. Three objects plus one object equals four objects. One plus one equals two. Three plus two equals five. Five minus two equals three.' }] });
    let studio=make();
    const draft = resume ? await studio.open(resume.id) : await studio.prepare(scenario?.input || { request: 'A beginner course on counting and addition, exactly two units with one lesson per unit. Teach counting objects, then adding small groups. Use the supplied facts and simple examples.', units: 2, level: 'school' }, note);
    await fs.writeFile(path.join(out, 'outline.json'), JSON.stringify(draft.outline, null, 2));
    await fs.writeFile(path.join(out, 'resume.json'), JSON.stringify({ base, id: draft.id }, null, 2));
    if (!draft.approved) await studio.approve(draft.id, draft.revision, draft.outline);
    let interrupted=false;
    if(process.argv.includes('--interrupt')&&!resume){
      const request=engine.request;let lessons=0;
      engine.request=async(op,msg,options)=>{if(op==='courses.lesson'&&++lessons===2)throw new Error('Deliberate bench interruption');return request(op,msg,options)};
      await assert.rejects(studio.resume(draft.id,note),/Deliberate bench interruption/);interrupted=true;
      engine.request=request;studio=make();note('Resuming saved work after deliberate interruption');
    }
    const saved = await studio.resume(draft.id, note);
    const course = await store.full(saved.id);
    await fs.writeFile(path.join(out, 'course.json'), JSON.stringify(course, null, 2));
    // Playback/export remain deterministic and do not ask this engine again.
    await store.approve(saved.id);
    const exported = await store.exported(saved.id), recipient = new CourseStore(path.join(base, 'recipient'));
    const transferable=JSON.parse(exported);transferable.status='draft';
    transferable.notes=[...(transferable.notes||[]),'Evaluation fixture. Programmatic approval was used only to test transfer; inspect before teaching or sharing.'];
    await fs.writeFile(path.join(out,'course.integracourse'),JSON.stringify(transferable,null,2));
    await recipient.add(JSON.parse(exported));
    const before = calls.length;
    client.close({silent:true});engine.request=async()=>{throw new Error('No AI available during playback')};
    let questions=0,lessons=0,sets=0;
    for(const unit of course.units)for(const item of unit.items){
      const qs=item.kind==='lesson'?item.steps.filter(s=>s.question).map(s=>s.question):item.questions;
      const answers={};
      for(const q of qs){
        assert.ok(['choice','numeric','read'].includes(q.type),'compact benchmark has deterministic numeric/choice answers');
        const wrong=q.type==='choice'?(q.answer+1)%q.choices.length:q.answer+Math.max(1,(q.tolerance||0)*4);
        assert.equal((await recipient.check(course.id,q.id,wrong)).correct,false);
        assert.equal((await recipient.check(course.id,q.id,q.answer)).correct,true);answers[q.id]=q.answer;questions++;
      }
      if(item.kind==='lesson'){await recipient.step(course.id,item.id,item.steps.length-1,true);lessons++;}
      else {const result=await recipient.submit(course.id,item.id,answers);assert.equal(result.attempt.pass,true);assert.equal(result.attempt.score,qs.length);sets++;}
    }
    const progress=await recipient.progress(course.id);assert.equal(Object.keys(progress.lessons).length,lessons);assert.equal(Object.keys(progress.practice).length,sets);
    const reopened=new CourseStore(path.join(base,'recipient'));assert.deepEqual(await reopened.progress(course.id),progress);
    assert.equal(calls.length, before);
    assert.ok(!exported.includes(base)&&!exported.includes(modelFile),'private paths do not transfer');
    const report = { ok: true, model: settings.model, elapsedMs: Date.now() - started, units: course.units.length,
      activities: course.units.flatMap(u => u.items).length, calls, accounting: events, notes: course.notes, offlineTransfer: true,
      offline:{lessons,sets,questions,wrongAndCorrectGrading:true,progressReopens:true,engineClosed:true},interrupted,
      visualKinds:course.units.flatMap(u=>u.items).flatMap(i=>i.steps||[]).filter(s=>s.visual).map(s=>({kind:s.visual.kind,library:s.visual.library,purpose:s.visual.purpose})),
      contentQuality:'Not certified by mechanical checks; inspect course and rendered visuals separately.' };
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); note('PASS: generated, checked, exported and opened without AI');
    await fs.rm(base, { recursive: true, force: true }); await fs.rm(path.join(out, 'resume.json'), { force: true });
  } catch (error) {
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify({ ok: false, model:path.basename(modelFile),elapsedMs:Date.now()-started,
      error: error.message, calls, accounting: events,offlineTransfer:false,contentQuality:'Generation failed; no complete course was approved.' }, null, 2));
    throw error;
  } finally { client.close({ silent: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
