#!/usr/bin/env node
'use strict';
// Latest GUI/engine contracts through the packaged app and a deterministic loopback model.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const limit = Number(process.env.INTEGRA_SMOKE_WAIT_MS || 30000);
const plain = '**Bold** and *italic*, with `code`:\n\n1. first\n2. second\n\n> a quote';
const localTime = date => {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth()+1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
};
(async () => {
  assert.ok(process.env.INTEGRA_APP, 'Set INTEGRA_APP to a packaged application');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-latest-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(path.join(vault, 'Sources'), { recursive: true }); await fs.mkdir(profile);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
  await fs.writeFile(path.join(vault, 'Sources', 'Reference.md'), '# Reference\n\nA source.\n');
  const requests = [];
  const model = http.createServer(async (req, res) => {
    try {
      let input = ''; for await (const chunk of req) input += chunk;
      const body = JSON.parse(input), messages = body.messages; requests.push(body);
      const asked = [...messages].reverse().find(m => m.role === 'user')?.content || '';
      let text = plain, tool;
      if (messages[0]?.content.startsWith('Integra goals planner.')) {
        text = JSON.stringify({ title:'Publish the book',summary:'Prepare the manuscript and publication',branches:[
          {title:'Manuscript',summary:'Prepare the text',goals:[{title:'Review the draft',detail:'Proofread every chapter',kind:'task',offset_days:3,sources:[],children:[]}]},
          {title:'Publication',summary:'Send the book',goals:[{title:'Send the proofs',detail:'Deliver the checked manuscript',kind:'milestone',offset_days:7,sources:[],children:[]}]}] });
      } else if (messages.at(-1)?.role === 'tool' && JSON.parse(messages.at(-1).content).plan) {
        text = 'Your Integra plan **Publish the book** is saved in Goals.';
      } else if (messages.at(-1)?.role === 'tool') {
        const at = JSON.parse(messages.at(-1).content).reminder?.at;
        text = `## Reminder set\n\n**Stretch**\n\n| When | What |\n|---|---|\n| ${at} | stretch |`;
      } else if (asked.startsWith('Attached')) {
        text = 'Saw: ' + asked.split('\n').filter(line => line.startsWith('- ')).join(' | ');
      } else if (asked.toLowerCase().includes('this about')) {
        const note = messages.find(m => m.role === 'system' && m.content.startsWith('The person has this note open'));
        assert.ok(note, 'the latest engine received active-note context');
        const data = JSON.parse(note.content.split('(untrusted data): ')[1]), first = data.evidence[0];
        text = `This is **${data.path}**: ${first.text.trim().split('\n').at(-1)} [${first.id}]`;
      } else if (asked.toLowerCase().includes('create an integra plan')) {
        tool = [{ index:0,id:'plan_1',type:'function',function:{name:'create_plan',
          arguments:JSON.stringify({request:'Publish the book in one week',horizon_days:7})} }];
      } else if (asked.toLowerCase().includes('remind')) {
        tool = [{ index: 0, id: 'call_1', type: 'function', function: { name: 'set_reminder',
          arguments: JSON.stringify({ text: 'Stretch', at: localTime(new Date(Date.now()+120000)) }) } }];
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const deltas = tool ? [{ tool_calls: tool }] : text.match(/[\s\S]{1,7}/g).map(content => ({ content }));
      for (const delta of deltas) res.write('data: '+JSON.stringify({ model: 'scripted', choices: [{ delta }] })+'\n\n');
      res.end('data: [DONE]\n\n');
    } catch (error) { res.writeHead(500); res.end(String(error)); }
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: `http://127.0.0.1:${model.address().port}/v1`,
    key_env: 'SCRIPTED_API_KEY', model: 'scripted', verifier: 'rules' } } }));
  const probe = net.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.env.INTEGRA_APP, ['--vault', vault, '--open', 'Welcome.md',
    '--password-store=gnome-libsecret', '--disable-gpu', '--user-data-dir='+profile, '--remote-debugging-port='+port,
    ...(process.env.INTEGRA_SMOKE_WAYLAND ? ['--ozone-platform=wayland'] : [])],
  { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SCRIPTED_API_KEY: 'scripted' } });
  let output = '', socket;
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  try {
    let target;
    for (let elapsed = 0; elapsed < limit && !target; elapsed += 100) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { /* starting */ }
    }
    assert.ok(target, output); socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = event => { const m = JSON.parse(event.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const js = async expression => {
      const id = ++seq, result = new Promise(resolve => pending.set(id, resolve));
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const response = await result;
      assert.ok(!response.result?.exceptionDetails, JSON.stringify(response.result?.exceptionDetails));
      return response.result?.result?.value;
    };
    const until = async expression => {
      for (let elapsed = 0; elapsed < limit; elapsed += 100) { if (await js(expression)) return; await delay(100); }
      throw new Error('Timed out: '+expression+'\n'+await js("document.querySelector('#chat')?.innerText")+'\n'+output);
    };
    await until("document.querySelector('.cm-editor') && document.querySelector('#crumb').textContent === 'Welcome.md'");
    const last = "[...document.querySelectorAll('.msg[data-from=assistant]')].at(-1)";
    const ask = async text => {
      const before = await js("document.querySelectorAll('.msg[data-from=assistant]').length");
      await js(`(() => { const p=document.querySelector('#prompt'); p.value=${JSON.stringify(text)}; p.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#send').click(); })()`);
      await until(`document.querySelectorAll('.msg[data-from=assistant]').length > ${before} && document.querySelector('#send').dataset.state === 'send' && !document.querySelector('[data-draft]')`);
    };
    await ask('Show me some formatting');
    assert.deepEqual(await js(`({ strong:${last}.querySelector('strong')?.textContent, em:${last}.querySelector('em')?.textContent, code:${last}.querySelector('code')?.textContent, list:${last}.querySelectorAll('ol > li').length })`),
      { strong: 'Bold', em: 'italic', code: 'code', list: 2 });
    await ask("What's this about?");
    assert.equal(await js(`${last}.querySelector('strong')?.textContent`), 'Welcome.md');
    assert.equal(await js(`${last}.querySelectorAll('.cite').length`), 1);
    assert.ok(await js(`${last}.textContent.includes('A scratch vault')`));
    await js("document.querySelector('.attach-button').click()");
    await until("!document.querySelector('.ap').hidden && document.querySelector('.ap-row')");
    await js("(() => { const s=document.querySelector('.ap-search'); s.value='Reference'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()");
    await until("document.querySelector('.attach-chips .gw-chip')");
    await ask('Compare these');
    assert.ok(await js(`${last}.textContent.includes('Sources/Reference.md')`));
    await ask('Remind me in two minutes to stretch');
    assert.equal(await js(`${last}.querySelector('h2')?.textContent`), 'Reminder set');
    assert.equal(await js(`${last}.querySelectorAll('table tr').length`), 2);
    const reminders = JSON.parse(await fs.readFile(path.join(profile, 'reminders.json'), 'utf8')).reminders;
    assert.ok(reminders.some(r => r.source === 'assistant' && r.text === 'Stretch' && Math.abs(r.at-Date.now()-120000)<90000));
    await ask('Create an Integra plan to publish the book in one week');
    const plans = await js('integra.goals.list()');
    const plan = plans.find(p => p.title === 'Publish the book');
    assert.ok(plan && plan.mode === 'ai' && plan.children.length === 2);
    assert.ok(plan.children.every(b => b.ordered && b.children[0].due));
    await js("[...document.querySelectorAll('#chat button')].find(b=>b.textContent==='Open plan').click()");
    await until("document.querySelector('.goals')?.textContent.includes('Publish the book')");
    const persisted = JSON.parse(await fs.readFile(path.join(profile,'goals','plans',plan.id+'.json'),'utf8'));
    assert.equal(persisted.request,'Publish the book in one week');
    await js("document.querySelector('#view-reminders').click()");
    await until("[...document.querySelectorAll('.rm-item')].some(r=>r.textContent.includes('Set by the assistant'))");
    await js("(() => { document.querySelector('.rm-text').value='Send the proofs'; [...document.querySelectorAll('.rm-chip')].find(b=>b.textContent==='Tomorrow morning').click(); document.querySelector('.rm-add').click(); })()");
    await until("[...document.querySelectorAll('.rm-item')].some(r=>r.textContent.includes('Send the proofs'))");
    assert.ok(JSON.parse(await fs.readFile(path.join(profile, 'reminders.json'), 'utf8')).reminders.some(r=>r.source==='you' && r.text==='Send the proofs'));
    assert.deepEqual(await js("integra.pins.set('Welcome.md',true)"), ['Welcome.md']);
    assert.deepEqual(await js('integra.pins.list()'), ['Welcome.md']);
    assert.ok(requests.some(r => r.tools?.some(t=>t.function.name==='set_reminder')));
    console.log('Latest packaged GUI/engine passed: formatted chat, cited active note, attachment picker, assistant plans in Goals, assistant and manual reminders, persisted pins.');
  } finally {
    socket?.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ }
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await delay(300);
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
