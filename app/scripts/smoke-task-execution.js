'use strict';
// Exercise the real renderer and host in an isolated app profile through Electron's CDP port.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const net = require('node:net');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  assert.ok(process.env.INTEGRA_ENGINE || process.env.INTEGRA_APP, 'Set INTEGRA_ENGINE or INTEGRA_APP');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-board-smoke-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  await fs.mkdir(path.join(vault,'Notes/Subfolder'),{recursive:true});await fs.writeFile(path.join(vault,'Notes/Child.md'),'# Child');await fs.writeFile(path.join(vault,'Notes/Subfolder/Nested.md'),'# Nested');
  await fs.writeFile(path.join(vault, 'Purpose.md'), '# Sources\n\nEvery inquiry begins with a question that is smaller than it looks.\n\n- Read the primary text before any commentary on it.\n- Keep a note of where each claim came from.\n\n## Drafting\n\nA first draft is for finding out what you think; a second is for saying it.\n\n> What is written without effort is in general read without pleasure.');
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(process.env.INTEGRA_APP || require('electron'), [...(process.env.INTEGRA_APP ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), '--assistant-demo', '--vault', vault,
    `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, INTEGRA_ENGINE:process.env.INTEGRA_ENGINE} });
  let socket, sequence = 0; const requests = new Map(), errors = [];
  child.stderr.on("data", bytes => { if (/\[renderer:error\]/.test(bytes.toString())) { errors.push(bytes.toString()); if (process.env.SHOW_ERRORS) console.log(bytes.toString().slice(0, 600)); } });
  child.stdout.resume();
  const command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression: `(async()=>{return (${expression})})()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression.slice(0, 160)} :: ${result.exceptionDetails.exception?.description?.split('\n')[0] || JSON.stringify(result.exceptionDetails).slice(0, 200)}`); return result.result?.value;
  };
  const run = expression => evaluate(`(async()=>{${expression}})()`);
  const until = async expression => { const start = Date.now(); while (Date.now() - start < 15000) { if (await evaluate(expression)) return; await pause(60); } if (process.env.SHOW_ERRORS) console.log('STATE', await evaluate(`JSON.stringify({cards:document.querySelectorAll('.pb-card').length, po:!!document.querySelector('.po'), cm:!!document.querySelector('.po .cm-editor'), poText:document.querySelector('.po')?.textContent.slice(0,80), page:document.querySelector('.gv-board')?.hidden, toast:document.querySelector('.gv-toast')?.textContent})`)); throw new Error(`Timed out: ${expression}`); };
  try {
    let target;
    for (let i = 0; i < 150; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && p.url.endsWith('index.html')); } catch { /* starting */ }
      if (target) break; await pause(100);
    }
    assert.ok(target, 'app page became available'); socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const m = JSON.parse(event.data), pending = requests.get(m.id); if (pending) { requests.delete(m.id); m.error ? pending.reject(new Error(m.error.message)) : pending.resolve(m.result); } });
    await until('!!window.integra && !!document.querySelector(".cm-editor")');
    if (process.env.SHOW_ERRORS) { socket.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(m.params.exceptionDetails).slice(0, 700)); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') console.log('CERR', JSON.stringify(m.params.args).slice(0, 500)); }); await command('Runtime.enable'); }
    await run(`document.getElementById('panel-right').dataset.open='true';document.documentElement.dataset.motion='off'`);
    await run(`const p=document.querySelector('#prompt');p.value='Purpose';p.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    await until(`!!document.querySelector('[data-from=assistant] .sources button') && document.querySelector('#send').dataset.state==='send'`);
    assert.equal(await evaluate(`document.querySelectorAll('.assistant-task-work').length`),0,'simple answers have no task chrome');
    await run(`window.testChat=document.querySelector('#chat');window.testTask={id:'test',objective:'Compare primary sources',state:'running',plan:[{title:'Compare sources',state:'running'}],children:{},usage:{requests:3}};
      window.testAssistant={chat:testChat,busy:true,lastSent:'Compare primary sources',progress:document.createElement('div'),api:{taskStatus:async()=>testTask,cancel:async()=>{window.cancelled=true}},bubble:(who,text)=>{const el=document.createElement('div');el.className='msg';el.dataset.from=who;el.textContent=text;testChat.append(el);return el}};testChat.append(testAssistant.progress);
      window.testUI=(await import('./js/assistantTasks.js')).assistantTasks(testAssistant);
      testUI.event({type:'turn_started',task_id:'test'});testUI.event({type:'task_progress',task_id:'test',phase:'plan',steps:testTask.plan});
      testUI.event({type:'task_progress',task_id:'test',child_id:'a',objective:'Independent source review',state:'running'});`);
    await run(`(await import('./js/assistant.js')).Assistant.prototype.loading.call(testAssistant,true)`);
    assert.equal(await evaluate(`document.querySelector('.assistant-task-work').open`),false);
    assert.match(await evaluate(`document.querySelector('.task-summary').textContent`),/Working.*1 assignment running/);
    await run(`document.querySelector('.assistant-task-work').open=true;testTask.children={a:{objective:'Independent source review',state:'completed',result:{output:'Evidence summary <script>unsafe</script>'}}};testTask.state='interrupted';testAssistant.busy=false;testUI.event({type:'done',task_id:'test',status:'interrupted'})`);
    await until(`document.querySelector('.task-assignment-result')?.textContent.includes('Evidence summary')`);
    assert.equal(await evaluate(`document.querySelectorAll('.task-assignment-result script').length`),0);
    assert.match(await evaluate(`document.querySelector('.task-summary').textContent`),/^Paused/);
    await run(`window.researchCalls=[];window.researchFixture={api:{onEvent:()=>{}},send:async(...args)=>researchCalls.push(args)};(await import('./js/assistantResearch.js')).assistantResearch(researchFixture);await researchFixture.startResearch('Compare sources',['Purpose.md'])`);
    assert.deepEqual(await evaluate('researchCalls'),[['Compare sources',{taskKind:'research',taskNotes:['Purpose.md']}]]);
    await run(`document.querySelector('#settings').click()`);await until(`!!document.querySelector('dialog[open]')`);
    await run(`document.querySelector('.settings-menu [data-section=assistant]').click()`);
    assert.equal(await evaluate(`!![...document.querySelectorAll('.settings-menu button')].find(e=>e.dataset.section==='roles' && e.textContent.includes('Execution'))`),true);
    await run(`document.querySelector('dialog[open]').close()`);
    if (process.env.INTEGRA_SMOKE_SCREENSHOT) { const image=await command('Page.captureScreenshot',{format:'png'});await fs.writeFile(process.env.INTEGRA_SMOKE_SCREENSHOT,Buffer.from(image.data,'base64')); }
    assert.equal(errors.length,0,errors.join('\n'));console.log('Engine + real Electron answer passed; compact task disclosure, saved helper output, paused status, Research delegation, Execution settings and safe rendering passed.');

  } finally {
    socket?.close(); child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) return resolve(); child.once('exit', resolve); setTimeout(resolve, 3000); });
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
