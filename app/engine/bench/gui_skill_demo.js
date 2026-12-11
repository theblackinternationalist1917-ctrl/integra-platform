#!/usr/bin/env node
'use strict';
/*
 * The library-text skill, live in the app: a throwaway copy of a vault, one skill note added to the
 * copy, a request typed into the assistant panel, the page fetch approved, the review card
 * photographed, the proposal accepted by its button, and the note read back from the copy.
 *
 *   with_keys.py node bench/gui_skill_demo.js --vault "<vault>" --url "<page>" --label <name>
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'); const fsp = require('node:fs/promises');
const os = require('node:os'); const path = require('node:path'); const net = require('node:net');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const SOURCE = arg('--vault'), URL_ = arg('--url'), LABEL = arg('--label') || 'skill-demo';
const OUT = path.join(__dirname, 'results', `skill-${LABEL}`);
const delay = ms => new Promise(r => setTimeout(r, ms));
const SKILL = `---
integra_skill: library-text
description: Add a text to the library as one note built from the library template, following How to add a text.
template: Templates/Credit - Title - Year.md
instructions: GLM Instructions/How to add a text.md
folder: Content/Library
filename: "{credit} - {title} - {year}"
credit: [author, organization]
one_of: [author, organization]
type: [article, report, preface, resolution, book, issue, video, audiobook]
medium: [article, book, video, audiobook]
dates: [date_published, date_added]
tags: 3-5
body: {CREDIT: credit, TITLE: title, EDITION NOTE: edition_note}
---
The complete text starts after the page's own title and publication line and ends with the work's last words
(footnotes included); leave out the site's menus, share buttons and links to other articles.
`;

(async () => {
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-skill-demo-'));
  const vault = path.join(scratch, 'vault'); await fsp.mkdir(OUT, { recursive: true });
  await fsp.cp(SOURCE, vault, { recursive: true, filter: src => !path.basename(src).startsWith('.') && (fs.statSync(src).isDirectory() || src.endsWith('.md')) });
  await fsp.mkdir(path.join(vault, 'Integra/Skills'), { recursive: true });
  await fsp.writeFile(path.join(vault, 'Integra/Skills/Library text.md'), SKILL);
  const profile = path.join(scratch, 'profile'); await fsp.mkdir(profile);
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: {
    provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash',
    verifier: 'local', meaning_search: false } } }));
  const keychain = path.join(scratch, 'demo.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'demo', keychain]); execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'demo', keychain]);
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), ['.', '--vault', vault, '--user-data-dir=' + profile, '--remote-debugging-port=' + port],
    { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let socket;
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) { await delay(100); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch {} }
    socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((res, rej) => { socket.onopen = res; socket.onerror = rej; });
    let seq = 0; const pending = new Map();
    socket.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const cdp = (method, params = {}) => { const id = ++seq; const p = new Promise(r => pending.set(id, r)); socket.send(JSON.stringify({ id, method, params })); return p; };
    const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
    const shot = async name => { await evaluate("document.querySelector('#chat').parentElement.scrollTop = 0; true");
      const card = await evaluate(`(() => { const c = [...document.querySelectorAll('#chat .msg')].find(m => m.querySelector('details')); if (!c) return null; c.scrollIntoView(); return true; })()`);
      const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64')); return card; };
    for (let n = 0; n < 150 && !(await evaluate("!!document.querySelector('#prompt') && !!document.querySelector('.assistant-controls select')")); n++) await delay(100);
    await evaluate(`window.__events = []; window.integra.assistant.onEvent(e => window.__events.push({ ...e, t: performance.now() })); true`);
    await evaluate(`(() => { const s = document.querySelector('.assistant-controls select'); s.value = 'sandbox'; s.dispatchEvent(new Event('change')); })()`);
    await evaluate("document.querySelector('#prompt').focus()"); await delay(1500);
    const request = `Add this text to the library: ${URL_}`;
    const start = await evaluate(`(() => { const t = performance.now(); const p = document.querySelector('#prompt'); p.value = ${JSON.stringify(request)};
      p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return t; })()`);
    let done = false, approvals = 0;
    for (let n = 0; n < 3000 && !done; n++) {
      await delay(100);
      approvals += await evaluate(`(() => { const b = [...document.querySelectorAll('button')].filter(x => x.textContent === 'Approve once'); b.forEach(x => x.click()); return b.length; })()`);
      done = await evaluate(`window.__events.some(e => e.type === 'done')`);
    }
    await delay(500);
    await shot('1-review-card.png');
    const events = await evaluate('window.__events');
    const proposal = events.filter(e => e.type === 'proposal').pop();
    const accepted = await evaluate(`(async () => { const b = [...document.querySelectorAll('button')].find(x => x.textContent === 'Accept change' && !x.disabled);
      if (!b) return false; b.click(); await new Promise(r => setTimeout(r, 1500)); return true; })()`);
    await shot('2-accepted.png');
    const reasoning = events.filter(e => e.type === 'accounting' && e.source === 'reasoning');
    const written = proposal && fs.existsSync(path.join(vault, proposal.proposal.path)) ? fs.readFileSync(path.join(vault, proposal.proposal.path), 'utf8') : null;
    if (written) fs.writeFileSync(path.join(OUT, path.basename(proposal.proposal.path)), written);
    const summary = { request, seconds: +((events.find(e => e.type === 'done').t - start) / 1000).toFixed(1), approvals, accepted,
      model_calls: reasoning.length, input_tokens: reasoning.reduce((a, e) => a + (e.input_tokens || 0), 0),
      output_tokens: reasoning.reduce((a, e) => a + (e.output_tokens || 0), 0),
      tools: events.filter(e => e.type === 'tool' && e.status === 'started').map(e => `${e.name} ${JSON.stringify(e.arguments).slice(0, 160)}`),
      tool_errors: events.filter(e => e.type === 'tool' && e.status === 'finished' && e.error).map(e => `${e.name}: ${e.error}`),
      path: proposal?.proposal.path || null, warnings: proposal?.proposal.verification?.warnings || [],
      answer: (events.filter(e => e.type === 'answer').pop() || {}).text, written_chars: written?.length || 0 };
    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    socket?.close(); try { process.kill(-child.pid, 'SIGTERM'); } catch {} await delay(500);
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch {}
    await fsp.rm(scratch, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
