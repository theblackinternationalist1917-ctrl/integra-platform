'use strict';
// Live DeepSeek generation through the source GUI and Python runtime; disposable notes/profile.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');
(async () => {
  assert(process.env.DEEPSEEK_API_KEY, 'DeepSeek credential is required');
  const root = path.resolve(__dirname, '..'), gui = path.resolve(root, '../Integra GUI');
  const out = path.join(root, 'bench/results/openui-deepseek'); await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-openui-deepseek-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile);
  const fixture = '# Enzyme comparison\n\n| Enzyme | Location | Optimum pH | Substrate |\n|---|---|---|---|\n| Pepsin | Stomach | 2 | Protein |\n| Amylase | Mouth | 7 | Starch |\n| Trypsin | Small intestine | 8 | Protein |\n\nThis is a small test dataset, not medical advice.\n';
  await fs.writeFile(path.join(vault, 'Enzymes.md'), fixture);
  const settings = { provider:'openai-compatible', base_url:'https://api.deepseek.com/v1', key_env:'DEEPSEEK_API_KEY', model:'deepseek-flash', verifier:'rules', max_output_tokens:6000 };
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({recentVaults:[], prefs:{assistant:settings}}));
  const engine = path.join(scratch, 'engine');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  await fs.writeFile(engine, '#!/bin/sh\nexec ' + quote(path.join(root,'.venv/bin/python')) + ' ' + quote(path.join(root,'runtime.py')) + '\n');
  await fs.chmod(engine, 0o700);
  const port = await freePort();
  const child = spawn(path.join(gui,'node_modules/.bin/electron'), [gui,'--vault',vault,'--open','Enzymes.md', '--user-data-dir='+profile,'--remote-debugging-port='+port],
    {stdio:['ignore','pipe','pipe'], env:{...process.env, INTEGRA_ENGINE:engine}});
  let log='', page; const results=[];
  child.stdout.on('data', b=>log+=b); child.stderr.on('data', b=>log+=b);
  const until = async (expression, ms=20000) => {
    for(let n=0;n<ms/100;n++){if(await page.js(expression)) return; await delay(100);}
    throw new Error('Timed out: '+expression);
  };
  const shot = async name => {const {data}=await page.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(out,name+'.png'),Buffer.from(data,'base64'));};
  try {
    for(let n=0;n<150&&!page;n++){
      await delay(100);
      try{const t=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t=>t.url.includes('index.html'));if(t)page=await session(t.webSocketDebuggerUrl);}catch{/* launching */}
    }
    assert(page,'Electron did not start');await until("!!document.querySelector('.assistant-welcome') && !!document.querySelector('.cm-content')");
    await delay(700);
    await page.js("document.documentElement.dataset.motion='off';document.documentElement.style.setProperty('--right-width','380px');document.querySelector('.assistant-tools button[aria-pressed=true]')?.click();window.__liveEvents=[];window.integra.assistant.onEvent(e=>window.__liveEvents.push(e));true");
    async function ask(id,prompt){
      console.log(JSON.stringify({task:id,status:'requesting',model:settings.model}));
      await page.js(`window.__liveEvents=[];document.querySelector('#prompt').value=${JSON.stringify(prompt)};document.querySelector('#prompt').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#send').click();true`);
      await until("window.__liveEvents.some(e=>e.type==='done'||e.type==='unavailable')",240000);
      await until("!document.querySelector('[data-draft]')",15000);
      await delay(800);
      const events=await page.js('window.__liveEvents');
      const answer=events.filter(e=>e.type==='answer').at(-1);
      const row={task:id,prompt,answer:answer?.text,sources:answer?.sources, status:events.find(e=>e.type==='done')?.status,
        errors:events.filter(e=>['error','unavailable'].includes(e.type)).map(e=>e.message),
        accounting:events.filter(e=>e.type==='accounting'),drafts:events.filter(e=>e.type==='answer_delta').length,
        dom:await page.js("(()=>{const el=[...document.querySelectorAll('#chat .msg[data-from=assistant]')].at(-1);return el?{views:el.querySelectorAll('.assistant-ui').length,fallbacks:el.querySelectorAll('.aui-fallback').length,tables:el.querySelectorAll('.aui-table').length,charts:el.querySelectorAll('.aui-barchart').length,diagrams:el.querySelectorAll('.aui-diagram').length,followups:el.querySelectorAll('.aui-followup').length,cites:el.querySelectorAll('.cite').length,raw_ids:/e[0-9a-f]{16}/.test(el.innerText)}:null})()")};
      results.push(row);await fs.writeFile(path.join(out,'results.json'),JSON.stringify({model:settings.model,results},null,2));
      console.log(JSON.stringify({...row,answer:row.answer?.slice(0,180),sources:row.sources?.length,accounting:row.accounting.map(e=>({source:e.source,model:e.model,input_tokens:e.input_tokens,output_tokens:e.output_tokens}))}));
      assert.equal(row.status,'completed');assert.equal(row.errors.length,0);assert(answer?.supported!==false);assert(row.drafts>0);assert.equal(row.dom.raw_ids,false);
      return row;
    }
    const comparison=await ask('comparison','Read Enzymes.md and compare all three enzymes in an interactive view. Include a table with location, optimum pH, and substrate; a bar chart of the actual pH values; summary metrics; and a follow-up button to explain the most acidic enzyme. Cite the note in prose.');
    assert.equal(comparison.dom.fallbacks,0);assert(comparison.dom.cites>=1);assert(comparison.dom.tables>=1);assert(comparison.dom.charts>=1);assert(comparison.dom.followups>=1);
    assert.equal(await page.js("[...document.querySelectorAll('.aui-table tbody tr')].length"),3);
    await shot('comparison-panel');
    await page.js("document.querySelector('#assistant-expand').click();true");await shot('comparison-wide');
    await page.js("document.querySelector('.aui-followup button').click();true");
    const follow=await page.js("document.querySelector('#prompt').value");assert(follow.trim());
    await ask('generated-follow-up',follow);await shot('follow-up');
    const diagram=await ask('expanded-diagram','Map the relationships between each enzyme, where it works, its substrate, and optimum pH. Help me see how these parts connect, using only Enzymes.md.');
    assert(diagram.dom.diagrams>=1);assert.equal(diagram.dom.fallbacks,0);
    await page.js("document.querySelector('.body-row').style.setProperty('--wide-center','220px');document.documentElement.style.setProperty('--left-width','180px');true");
    await until("[...document.querySelectorAll('.aui-diagram')].at(-1)?.dataset.orientation === 'horizontal'");
    await shot('diagram-wide');
    await page.js("window.__liveDiagram=[...document.querySelectorAll('.aui-diagram')].at(-1);document.querySelector('#assistant-expand').click();true");
    await until("window.__liveDiagram.dataset.orientation === 'vertical'");
    assert.equal(await page.js("window.__liveDiagram === [...document.querySelectorAll('.aui-diagram')].at(-1)"),true);
    await shot('diagram-panel');
    await page.js("document.querySelector('#assistant-expand').click();true");
    assert.equal(await page.js("document.querySelectorAll('.aui-toolbar,.aui-dialog').length"),0);
    const plain=await ask('plain-answer','In one short sentence, which enzyme has optimum pH 2? No chart or interactive view this time.');
    assert.match(plain.answer,/pepsin/i);assert.equal(plain.dom.views,0);
    assert.equal(await fs.readFile(path.join(vault,'Enzymes.md'),'utf8'),fixture);
    console.log(JSON.stringify({ok:true,model:settings.model,tasks:results.length,results:path.join(out,'results.json')}));
  }finally{page?.close();child.kill();await fs.writeFile(path.join(out,'app.log'),log);}
})().catch(e=>{console.error(e);process.exitCode=1;});
