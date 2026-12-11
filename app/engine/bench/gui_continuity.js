'use strict';
// Installed app, real bundled engine and host, disposable data, no external inference.
const fs = require('node:fs/promises');
const path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const { freePort, session, delay } = require('./gui_cdp');
const RULE = 'For the rest of this conversation: end new task lines with #later.';
const OLD = '- [ ] Anna: AGM hall booking, due 6 May.\n';
const NEW = OLD.replace('6 May', '9 May');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const EDIT_MARKER = 'Use the current note and revision checks before changing anything: ';
function editEvidence(messages) {
  const context = messages.find(m => m.role === 'system' && m.content?.includes(EDIT_MARKER))?.content;
  if (!context) return false;
  let records;
  try { records = JSON.parse(context.slice(context.indexOf(EDIT_MARKER) + EDIT_MARKER.length)); }
  catch { return false; }
  return Array.isArray(records) && records.some(e => e.path === 'tasks.md' && e.status === 'applied'
    && e.old_hash === hash(OLD) && e.new_hash === hash(NEW) && !e.truncated
    && e.changes?.split('\n').includes('-' + OLD.trimEnd())
    && e.changes?.split('\n').includes('+' + NEW.trimEnd()));
}
if (process.argv.includes('--selftest')) {
  const record = { path: 'tasks.md', status: 'applied', old_hash: hash(OLD), new_hash: hash(NEW), truncated: false,
    changes: ['--- ', '+++ ', '@@ -1 +1 @@', '-' + OLD.trimEnd(), '+' + NEW.trimEnd()].join('\n') };
  const messages = e => [{ role: 'system', content: EDIT_MARKER + JSON.stringify([e]) }];
  assert(editEvidence(messages(record)));
  assert(!editEvidence(messages({ ...record, path: 'unrelated.md' })));
  assert(!editEvidence(messages({ ...record, old_hash: hash(NEW), new_hash: hash(OLD),
    changes: ['-' + NEW.trimEnd(), '+' + OLD.trimEnd()].join('\n') })));
  assert(!editEvidence(messages({ ...record, changes: ['-' + NEW.trimEnd(), '+' + OLD.trimEnd()].join('\n') })));
  assert(!editEvidence(messages({ ...record, status: 'proposed' })));
  assert(!editEvidence([{ role: 'system', content: 'Confirmed note change evidence: unrelated.md 6 May 9 May' }]));
  console.log('Evidence oracle: correct record accepted; unrelated path, swapped hashes/content, reversed diff, unconfirmed record and date-only evidence rejected.');
  process.exit(0);
}
(async () => {
  const app = path.resolve(process.argv[2]), out = path.resolve(process.argv[3]);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-continuity-app-'));
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  await fs.mkdir(profile); await fs.mkdir(vault); await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(vault, 'tasks.md'), OLD);
  let child, page, log = '', calls = 0, chat, fixtureErrors = [];
  const observations = [];
  const model = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const b of req) raw += b;
      const input = JSON.parse(raw); calls++;
      if (input.stream) { res.writeHead(400); res.end('{}'); return; }
      const messages = input.messages;
      const userIndex = messages.findLastIndex(m => m.role === 'user');
      const prompt = messages[userIndex]?.content || '';
      const tools = messages.slice(userIndex + 1).filter(m => m.role === 'tool');
      const context = messages.filter(m => m.role === 'system').map(m => m.content || '').join('\n');
      let message = { role: 'assistant', content: 'Fixture acknowledgement.' };
      const tool = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{
        id: 'fixture-' + calls, type: 'function', function: { name, arguments: JSON.stringify(args) },
      }] });
      if (prompt.startsWith('Change Anna')) {
        message = !tools.length ? tool('read_note', { path: 'tasks.md' })
          : tools.length === 1 ? tool('propose_edit', { path: 'tasks.md', new_text: NEW, reason: 'Change the booking date.' })
          : { role: 'assistant', content: 'Date change ready for review.' };
      } else if (prompt.startsWith('Undo the earlier') || prompt.startsWith('Check retained')) {
        const instruction = context.includes(RULE) && context.includes('Earlier direct user standing instructions');
        const reference = editEvidence(messages);
        const sourceStillInHistory = messages.filter(m => m.role === 'user').some(m => m.content === RULE || m.content.startsWith('Change Anna'));
        observations.push({ prompt, instruction, reference, sourceStillInHistory, tools: tools.length });
        assert(instruction, 'standing instruction reached provider after trim/restart');
        assert(reference, 'exact before/after edit evidence reached provider');
        assert(!sourceStillInHistory, 'original instruction/edit prompts are outside carried history');
        message = prompt.startsWith('Check retained') ? { role: 'assistant', content: 'Retained evidence checked. #later' }
          : !tools.length ? tool('read_note', { path: 'tasks.md' })
          : tools.length === 1 ? tool('propose_edit', { path: 'tasks.md', new_text: OLD, reason: 'Restore the confirmed earlier date.' })
          : { role: 'assistant', content: 'Undo ready for review. #later' };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'fixture', choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
    } catch (e) { fixtureErrors.push(e.message); res.writeHead(500); res.end(JSON.stringify({ error: { message: e.message } })); }
  });
  await new Promise(r => model.listen(0, '127.0.0.1', r));
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: `http://127.0.0.1:${model.address().port}/v1`, key_env: 'FIXTURE_API_KEY', model: 'continuity-fixture', verifier: 'rules',
  } } }));
  async function until(expression) {
    for (let i = 0; i < 400; i++) { if (await page.js(expression)) return; await delay(100); }
    throw new Error('Timed out: ' + expression + '\n' + (await page.js('document.body.innerText')).slice(-1800));
  }
  async function start() {
    const port = await freePort();
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--user-data-dir=' + profile, '--remote-debugging-port=' + port], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FIXTURE_API_KEY: 'fixture-only-no-secret' },
    });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 400 && !page; i++) {
      await delay(100);
      try { const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html'));
        if (target) page = await session(target.webSocketDebuggerUrl); } catch { /* booting */ }
    }
    assert(page, 'installed renderer started');
    await until("!!window.integra?.assistant && !!document.querySelector('.assistant-tasks-toggle')");
    await page.js("window.__events=[];window.integra.assistant.onEvent(e=>window.__events.push(e));document.querySelector('.assistant-head button.is-on')?.click();true");
  }
  async function stop() {
    page?.close(); page = null;
    if (child?.exitCode === null) { const exited = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await exited; }
  }
  async function turn(prompt) {
    await page.js('window.__events=[];true');
    await page.js(`window.integra.assistant.turn(${JSON.stringify(prompt)})`);
    await until("window.__events.some(e=>e.type==='done')");
    const events = await page.js('window.__events');
    assert(!events.some(e => e.type === 'error' || (e.type === 'done' && e.status === 'error')), JSON.stringify(events));
    chat = events.find(e => e.chat)?.chat || chat;
    return events;
  }
  async function accept(events) {
    const proposal = events.find(e => e.type === 'proposal');
    assert(proposal, 'sandbox showed a proposal');
    await page.js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Accept change'&&!b.disabled).click();true");
    await until("window.__events.some(e=>e.type==='applied')");
  }
  async function state() { return page.js('window.integra.assistant.conversationState()'); }
  async function shot(name) { const png = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, name + '.png'), Buffer.from(png.data, 'base64')); }
  try {
    await start();
    await turn(RULE);
    await accept(await turn("Change Anna's AGM hall booking to 9 May in tasks.md."));
    assert.equal(await fs.readFile(path.join(vault, 'tasks.md'), 'utf8'), NEW);
    for (let i = 0; i < 14; i++) await turn('Filler question ' + i + ': acknowledge only.');
    const before = await state(); assert.equal(before.rules[0].text, RULE); assert.equal(before.edit_count, 1);
    const engine = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
      .map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).find(m => m && Number(m[2]) === child.pid && m[3].includes('integra-engine'));
    assert(engine, 'real bundled engine identified');
    process.kill(Number(engine[1]), 'SIGKILL');
    await until("window.__events.some(e=>e.type==='unavailable')");
    const afterEngine = await state(); assert.deepEqual(afterEngine, before);
    await accept(await turn('Undo the earlier date change in tasks.md; restore the date it had before.'));
    assert.equal(await fs.readFile(path.join(vault, 'tasks.md'), 'utf8'), OLD);
    await shot('after-engine-restart-undo');
    const beforeApp = await state(); assert.equal(beforeApp.edit_count, 2);
    await stop(); await start();
    await page.js(`window.integra.history.openChat(${JSON.stringify(chat)})`);
    const afterApp = await state(); assert.deepEqual(afterApp, beforeApp);
    await turn('Check retained instruction and earlier confirmed date change after restarting the app.');
    assert.equal(fixtureErrors.length, 0, fixtureErrors.join('\n'));
    await shot('after-app-restart');
    await page.js('window.integra.assistant.newConversation()');
    const otherChat = await state(); assert.deepEqual(otherChat, { rules: [], edit_count: 0 });
    await page.js(`window.integra.history.openChat(${JSON.stringify(chat)})`);
    await page.js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Instructions').click();true");
    await until("!!document.querySelector('.assistant-rules textarea')");
    assert.equal(await page.js("document.querySelector('.assistant-rules textarea').value"), RULE);
    const corrected = 'From now on: end new task lines with #next.';
    await page.js(`document.querySelector('.assistant-rules textarea').value=${JSON.stringify(corrected)};[...document.querySelectorAll('.assistant-rules button')].find(b=>b.textContent==='Save correction').click();true`);
    await until(`document.querySelector('.assistant-rules textarea')?.value===${JSON.stringify(corrected)} && ![...document.querySelectorAll('.assistant-rules button')].find(b=>b.textContent==='Save correction')?.disabled`);
    const afterCorrection = await state(); assert.equal(afterCorrection.rules.length, 1); assert.equal(afterCorrection.rules[0].text, corrected);
    await shot('corrected-instruction');
    await page.js("[...document.querySelectorAll('.assistant-rules button')].find(b=>b.textContent==='Forget').click();true");
    await until("!document.querySelector('.assistant-rules textarea')");
    const afterForget = await state(); assert.equal(afterForget.rules.length, 0); assert.equal(afterForget.edit_count, 2);
    await stop(); await start();
    await page.js(`window.integra.history.openChat(${JSON.stringify(chat)})`);
    const forgottenAfterRestart = await state(); assert.deepEqual(forgottenAfterRestart, afterForget);
    const engineFile = path.join(app, 'Contents/Resources/engine/integra-engine');
    const result = { passed: true, measuredAt: new Date().toISOString(), provider: 'deterministic local HTTP fixture', calls,
      app, engineSha256: crypto.createHash('sha256').update(await fs.readFile(engineFile)).digest('hex'),
      fillerTurns: 14, killedEnginePid: Number(engine[1]), before, afterEngine, beforeApp, afterApp,
      undoRestoredExactOriginal: true, appRestarted: true, reopenedSameChat: true, otherChat, afterCorrection, afterForget, forgottenAfterRestart, observations, fixtureErrors };
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  } finally {
    await stop(); model.closeAllConnections(); model.close();
    await fs.writeFile(path.join(out, 'app.log'), log);
    await fs.writeFile(path.join(out, 'fixture-observations.json'), JSON.stringify({ observations, fixtureErrors }, null, 2));
    await fs.rm(scratch, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
