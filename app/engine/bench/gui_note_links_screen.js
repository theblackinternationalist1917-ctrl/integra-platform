'use strict';
/*
 * W6.6 — increment 6's first slice, the app-boundary proof: a chat turn in the INSTALLED app whose
 * provider asks for `note_links`, and what the person reads.
 *
 * W6.1 put `note_links` in the engine (`e4d3eb6`), W6.2 made the GUI answer `vault.links` (`1ef4b6f`),
 * and W6.3 rebuilt, packaged and installed a runtime that *offers* the tool and *calls* the host op when
 * a host script asks. What none of those settle is the reading a person gets in the app: a turn driven
 * from the composer, the engine choosing `note_links`, the GUI's own `VaultHost` answering it, and the
 * resulting citation rendered in the chat. This drives `~/Applications/Integra.app` over CDP.
 *
 * The provider is a local fixture (no key, no spend) whose *second* reply cites the evidence id the
 * tool result just carried — an id that cannot exist unless `vault.links` was really answered by the
 * app's host, so the rendered citation is the app-boundary reading rather than a claim about the
 * fixture. Fixtures and preferences are disposable.
 *
 *   node bench/gui_note_links_screen.js <Integra.app> [outDir]
 *
 * Falsification (the same assertion against a pre-W6.1 engine must go red):
 *   WF_ENGINE=<path to a pre-W6.1 integra-engine> node bench/gui_note_links_screen.js <app> [outDir]
 * and to read the control's own (link-free) expectation:
 *   WF_ENGINE=<old engine> WF_EXPECT=none node bench/gui_note_links_screen.js <app> [outDir]
 * Re-run lines are in `ops/probes/2026-10-17-note-links-screen-w66.md`.
 */
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');

// The fixture vault: `Index.md` links to `Beta.md` on line 2, so the engine's note_links registers
// Index.md:2 as evidence and the citation a person reads is a line of Index.md.
const INDEX = 'Contents.\nSee [[Beta]].\n';
const ANSWER_WORD = 'Beta.md';
const PROMPT_TEXT = 'What does Index.md link to?';
const EXPECT = process.env.WF_EXPECT || 'links';   // 'links' | 'none'
const ENGINE = process.env.WF_ENGINE || '';        // overrides INTEGRA_ENGINE when set (the falsification)

/** A local OpenAI-compatible fixture: first reply asks for `note_links`, the second cites the id the
 *  tool result carried. Refuses streaming, as the other GUI fixtures do. */
async function fixture() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const b of req) raw += b;
    const input = JSON.parse(raw);
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    requests.push(input);
    const tools = [...input.messages].reverse().filter(m => m.role === 'tool');
    let message, finish;
    if (tools.length === 0) {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call_links', type: 'function',
        function: { name: 'note_links', arguments: JSON.stringify({ path: 'Index.md' }) } }] };
      finish = 'tool_calls';
    } else {
      // Cite what the tool returned. The id is an evidence id (`e` + 16 hex) minted from the host's own
      // answer, so an answer that cites it is proof the host answered `vault.links`.
      let id = null;
      try { const r = JSON.parse(tools[tools.length - 1].content); id = (r && r.evidence && r.evidence[0] && r.evidence[0].id) || null; } catch { /* not a link result */ }
      message = { role: 'assistant', content: id ? `Index.md links to ${ANSWER_WORD} [${id}].` : `Index.md links to ${ANSWER_WORD}.` };
      finish = 'stop';
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'fixture', choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, requests, url: `http://127.0.0.1:${server.address().port}/v1` };
}

async function run({ app, out, scratch }) {
  const profile = path.join(scratch, 'profile'), vault = path.join(scratch, 'vault');
  await fs.mkdir(profile, { recursive: true }); await fs.mkdir(vault, { recursive: true });
  await fs.writeFile(path.join(vault, 'Index.md'), INDEX);
  await fs.writeFile(path.join(vault, 'Beta.md'), '# Beta\n\nA linked note.\n');
  const fix = await fixture();
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: fix.url, key_env: 'FIXTURE_API_KEY', model: 'links-fixture', verifier: 'rules' } } }));
  let child, page, log = '';
  const out_ = {};
  const until = async (expr, n = 400) => { for (let i = 0; i < n; i++) { if (await page.js(expr).catch(() => false)) return true; await delay(100); } return false; };
  try {
    const port = await freePort();
    const env = { ...process.env, FIXTURE_API_KEY: 'fixture-only-no-secret' };
    if (ENGINE) env.INTEGRA_ENGINE = ENGINE;
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Index.md', '--use-mock-keychain',
      '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
    child.stdout.on('data', b => { log += b; }); child.stderr.on('data', b => { log += b; });
    for (let i = 0; i < 400 && !page; i++) { await delay(100); try { const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html')); if (t) page = await session(t.webSocketDebuggerUrl); } catch { /* booting */ } }
    assert(page, 'installed renderer started');
    // `.assistant-tasks-toggle` is created by the panel itself (taskControls), so it is the signal that
    // the composer's own listeners exist — the same one `gui_assistant_planning.js` waits on. Waiting
    // only for `#prompt` catches the element at parse time, before app.js wires the Enter key.
    assert(await until("!!window.integra?.assistant && !!document.querySelector('.assistant-tasks-toggle') && !!document.querySelector('#prompt')"), 'app ready with an assistant composer');
    // Open the assistant panel the way a person would, so the chat is laid out (a hidden panel still
    // returns text; the claim is about what is drawn).
    await page.js("(() => { const p = document.getElementById('panel-right'); if (p && p.dataset.open === 'false') document.getElementById('toggle-right').click(); return true; })()");
    assert(await until("document.getElementById('panel-right').dataset.open === 'true'"), 'the assistant panel is open');
    await page.js("window.__ev = []; window.integra.assistant.onEvent(e => window.__ev.push(e)); true");
    const before = await page.js("window.__ev.length");
    // Type into the composer and press Enter, exactly as a person does (app.js wires the keydown).
    await page.js(`(() => { const p = document.querySelector('#prompt'); p.focus(); p.value = ${JSON.stringify(PROMPT_TEXT)}; p.dispatchEvent(new Event('input')); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    const finished = await until("window.__ev.some(e => e.type === 'done')", 800);
    out_.providerCalls = fix.requests.length;
    out_.doneStatus = await page.js("(window.__ev.find(e => e.type === 'done') || {}).status || null");
    out_.events = await page.js("window.__ev.map(e => e.type + ':' + (e.name || e.status || e.event || ''))");
    out_.toolFinished = await page.js("window.__ev.filter(e => e.type === 'tool' && e.status === 'finished').map(e => ({ name: e.name, error: e.error || null }))");
    out_.eventErrors = await page.js("window.__ev.filter(e => e.type === 'error').map(e => e.message)");
    out_.chatText = await page.js("document.querySelector('#chat').innerText");
    // The last assistant bubble: its own words, the citation marks that rode through, and the source
    // list the engine's cited evidence produced — the tool's citation lines, as the person reads them.
    out_.answer = await page.js(`(() => { const a = [...document.querySelectorAll('#chat .msg[data-from=assistant]')]; const el = a[a.length - 1]; if (!el) return null;
      return { text: el.innerText, cites: el.querySelectorAll('.cite').length,
        sources: [...el.querySelectorAll('.sources button, .sources a')].map(b => b.textContent) }; })()`);
    // The tool result the engine handed the model — read out of the request the fixture received, so the
    // claim is about what the app's own host returned rather than about the answer the fixture wrote.
    out_.toolPayload = (() => {
      const last = fix.requests[fix.requests.length - 1] || {};
      const t = [...(last.messages || [])].reverse().find(m => m.role === 'tool');
      try { return t ? JSON.parse(t.content) : null; } catch { return null; }
    })();
    out_.rendererErrors = log.split('\n').filter(l => /\[renderer:(error|warning)\]/.test(l));
    await page.js("document.querySelector('#chat').parentElement.scrollTop = 0; true").catch(() => {});
    try { const png = await page.send('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(out, 'note-links.png'), Buffer.from(png.data, 'base64')); } catch { /* no shot */ }
    out_.finished = finished;
    return out_;
  } finally {
    page?.close();
    if (child && child.exitCode === null) {
      const done = new Promise(r => child.once('exit', r));
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      await Promise.race([done, delay(6000)]);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    await fs.writeFile(path.join(out, 'note-links.log'), log);
    fix.server.closeAllConnections(); fix.server.close();
  }
}

(async () => {
  const app = path.resolve(process.argv[2]);
  const out = path.resolve(process.argv[3] || '/tmp/wf-w66');
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-links-'));
  const key = await fs.mkdtemp(path.join(os.tmpdir(), 'fake-keychain-'));
  const keychain = path.join(key, 'test.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  process.env.INTEGRA_KEYCHAIN = keychain;
  try {
    const r = await run({ app, out, scratch });
    const result = { app, engine: ENGINE || '(installed)', expect: EXPECT, at: new Date().toISOString(), ...r };
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
    assert(r.finished, `the turn finished (events: ${JSON.stringify(r.events)})`);
    assert.equal(r.doneStatus, 'completed', `the turn completed (got ${r.doneStatus}; events ${JSON.stringify(r.events)})`);
    assert(r.answer && typeof r.answer.text === 'string', `an assistant bubble rendered (${JSON.stringify(r.answer)})`);
    assert(r.answer.text.includes(ANSWER_WORD), `the answer names the destination (${JSON.stringify(r.answer.text)})`);
    const sources = r.answer.sources || [];
    const linkSource = sources.filter(s => /Index\.md:2[–-]2(?!\d)/.test(s));
    const linkTool = (r.toolFinished || []).find(t => t.name === 'note_links');
    const ev = (r.toolPayload && r.toolPayload.evidence) || [];
    const linkRow = ev.find(x => x.path === 'Index.md' && x.start_line === 2);
    if (EXPECT === 'links') {
      // The claim: the GUI's own host answered vault.links, so the tool result carried the Index.md:2
      // line — the link itself — and the engine published that evidence as the citation a person reads.
      // Asserting the row *and* the rendered `path:line` ties the on-screen citation to that evidence.
      assert(r.toolPayload && r.toolPayload.path === 'Index.md', `the tool ran on Index.md (${JSON.stringify(r.toolPayload && r.toolPayload.path)})`);
      assert(linkRow, `the app's host returned the Index.md:2 row (evidence=${JSON.stringify(ev.map(x => `${x.path}:${x.start_line}`))})`);
      assert(String(linkRow.text).includes('[[Beta]]'), `the cited line carries the link itself (${JSON.stringify(linkRow.text)})`);
      assert(linkTool && !linkTool.error, `note_links ran without an error (${JSON.stringify(r.toolFinished)})`);
      assert(linkSource.length >= 1, `the rendered citation is the Index.md:2 line — the app-boundary reading (sources=${JSON.stringify(sources)})`);
      assert(r.answer.cites >= 1, `the citation mark rode through into the rendered text (cites=${r.answer.cites})`);
    } else {
      assert(!linkSource.length, `no Index.md:2 citation is rendered (sources=${JSON.stringify(sources)})`);
      assert.equal(r.answer.cites, 0, `no citation mark rode through (cites=${r.answer.cites})`);
      assert(linkTool && /unavailable in this session/.test(String(linkTool.error)), `note_links was refused by the engine (${JSON.stringify(r.toolFinished)})`);
    }
    assert.equal((r.eventErrors || []).length, 0, `no engine errors (${JSON.stringify(r.eventErrors)})`);
    assert.equal((r.rendererErrors || []).length, 0, `no renderer error/warning lines (${JSON.stringify(r.rendererErrors)})`);
    console.log(`ok expected=${EXPECT} engine=${ENGINE || '(installed)'}: answer "${r.answer.text.replace(/\n/g, ' ')}" cites=${r.answer.cites} sources=${JSON.stringify(sources)} providerCalls=${r.providerCalls}`);
    console.log(JSON.stringify({ passed: true, out }));
  } finally {
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    await fs.rm(scratch, { recursive: true, force: true }); await fs.rm(key, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
