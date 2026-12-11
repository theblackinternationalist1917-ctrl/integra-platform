'use strict';
// Actual downloaded-model planning plus several subject adapters in one saved lesson.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const { EngineClient } = require(path.join(GUI, 'src/main/engineClient'));
const { writeVisuals, visualValues } = require(path.join(GUI, 'src/main/goals/courseVisualJobs'));
const { CourseDrafts } = require(path.join(GUI, 'src/main/goals/courseDrafts'));
const arg = name => process.argv[process.argv.indexOf(name) + 1];
(async () => {
  if (!process.argv.includes('--model-file')) throw new Error('Give --model-file');
  const modelFile = path.resolve(arg('--model-file'));
  const out = path.resolve(process.argv.includes('--out') ? arg('--out') : 'bench/results/course-visual-libraries');
  await fs.mkdir(out, { recursive: true });
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-course-libraries-'));
  const client = new EngineClient([path.resolve('.venv/bin/python'), path.resolve('runtime.py')], { timeout: 600000 });
  const calls = [], started = Date.now();
  try {
    await client.hello();
    const settings = { provider: 'local', model: path.basename(modelFile), local_model_path: modelFile, verifier: 'rules' };
    const { session_id } = await client.request('session.open', { vault: base, settings, capabilities: ['vault.search', 'vault.read', 'vault.apply'] });
    const sources = [{ name: 'Mixed laboratory notes', text: 'Ethanol has molecular SMILES CCO: two carbon atoms bonded in a chain, with an oxygen at one end. In an illustrative laboratory model, temperature rise is y=x^2 for times x from 0 to 3. This curve is a mathematical example, not measured data. Compare the molecular connectivity with the accelerating shape of the temperature curve. Neither visual alone explains the other concept.' }];
    const lesson = { title: 'Structure and change in a laboratory', aim: 'Explain ethanol connectivity and interpret the illustrative temperature function.' };
    const animations=process.argv.includes('--animate');
    if(animations){sources[0]={name:'Motion notes',text:'In constant-velocity motion, a particle covers equal distances in equal times. In an illustrative six-second example, position increases linearly from 80 to 520 screen units. Show several equally spaced position marks and a moving particle that reaches each mark at equal time intervals. This is a mathematical illustration, not measured data. A useful first frame should show the track and its explanatory labels.'};lesson.title='Equal distances in equal times';lesson.aim='Use an original animated graphic to show constant-velocity motion along a straight line.';}
    const drafts = new CourseDrafts(base);
    let r = await drafts.create('fixture', { sources, images: [], animations, request: animations?'Create an original animated graphic for the motion notes. Design meaningful shapes, labels and motion; use no stock machine or anatomy illustration.':'' });
    r = await drafts.update(r.id, r.scope, r.revision, v => {
      v.outline = { title: 'An open-ended exploration of a laboratory' };
      v.jobs.lesson = { item: { steps: [{ type: 'read', body: sources[0].text }] } };
    });
    const engine = { request: async (op, msg, opts) => {
      calls.push({ op, kind: msg.kind || null, inputChars: JSON.stringify(msg).length });
      return client.request(op, { ...msg, session_id }, opts);
    } };
    await writeVisuals({ get: () => r, save: async change => { r = await drafts.update(r.id, r.scope, r.revision, change); },
      key: 'lesson', lesson, wanted: { sources: [] }, guard() {}, engine,
      progress: text => console.log(`${((Date.now()-started)/1000).toFixed(1)}s ${text}`) });
    const visuals = visualValues(r.jobs.lesson);
    await fs.writeFile(path.join(out, 'visuals.json'), JSON.stringify(visuals, null, 2));
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify({ model: settings.model, elapsedMs: Date.now()-started,
      plan: r.jobs.lesson.visualPlan, accepted: visuals.map(v => ({ kind: v.kind, library: v.library })), calls, notes: r.notes }, null, 2));
    const { checkCourse } = await import(pathToFileURL(path.join(GUI, 'src/renderer/js/courseFormat.js')));
    const course = checkCourse({ title: 'Model-generated mixed-library example', status: 'draft', author: `Written with ${settings.model}`,
      notes: ['A model-generated library integration example; inspect its teaching content before approval.'], units: [{ title: 'Laboratory', items: [{ kind: 'lesson', title: lesson.title,
      steps: [{ type: 'read', body: sources[0].text }, ...visuals.map(visual => ({ type: 'visual', visual }))] }] }] });
    await fs.writeFile(path.join(out, 'example.integracourse'), JSON.stringify(course, null, 2));
    console.log(`PASS: ${visuals.length} accepted visuals, ${new Set(visuals.map(v => v.library)).size} libraries`);
  } finally { client.close({ silent: true }); await fs.rm(base, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
