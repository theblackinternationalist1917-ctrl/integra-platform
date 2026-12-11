'use strict';
/*
 * W2.3h — the source-grounding notice, rendered on screen in the INSTALLED app, both routes.
 *
 * The engine half (`cbd57c6`) and the app half (`0de3b76`) landed, and W2.3g rebuilt/installed an
 * engine that answers `goals.source_check`. What no unit test settles is whether the notice a person
 * would read actually renders in the packaged app. This drives `~/Applications/Integra.app` over CDP,
 * through the wizard, on two routes — a plan made without staging, and one a draft produced — and
 * asserts the rendered card names the goal the sources do not ground.
 *
 * The provider is a local fixture (no key, no spend); the judge is the engine's own bundled
 * entailment model, which is the thing under test. Fixtures and preferences are disposable.
 *
 *   node bench/gui_source_grounding_screen.js <Integra.app> [outDir]
 *
 * `WF_CONTROL=failing` (W2.11) is the other reading of the same surface: `INTEGRA_ENGINE` points at a
 * build that cannot answer `goals.source_check`, so the check fails and the card must carry the
 * unchecked notice with no grounds list — and the same run against the current engine must take that
 * assertion red. `WF_CONTROL=nomaterial` / `grounded` remain W2.3h's controls.
 * `WF_CONTROL=failing-list` (W2.12) is the negative control for that "no grounds list" clause: the same
 * failing route with an empty `.gw-grounds` list put into the card, so the absence assertion must go red
 * where the earlier `length === 0` reading stayed green. Re-run lines are in
 * `ops/probes/2026-10-17-failing-list-assertion-w212.md`.
 * `WF_CONTROL=untied` (W6.9) drives the favourable side: every goal's detail is grounded; a vault note
 * and a file (`untied-source.txt`, fed to the picker's own hidden file input) join the material; the
 * engine's provenance must show the note tied (the `path` and `revision` the host read it at) while
 * the file rides untied, and the saved card must carry the engine's scope sentence on screen — where
 * a pre-W6.9 card swallows it and the same run goes red.
 */
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { session, freePort, delay } = require('./gui_cdp');

const UNGROUNDED = "Austria-Hungary mobilised its army to support Serbia against Russia.";
const GROUNDED = "Russia mobilised its army in support of Serbia.";
// Two negative controls for the falsification: `nomaterial` adds no source note (the check is skipped
// and returns null), `grounded` keeps the material but makes every goal's detail grounded, so the
// report comes back `no_unsupported_found`. Either must take the rendered-notice assertion red.
const CONTROL = process.env.WF_CONTROL || '';
// `failing` is the W2.11 mode: point INTEGRA_ENGINE at an engine that cannot answer
// `goals.source_check` (a build older than the op), so the check itself fails and the app must render
// the unchecked notice rather than reading as quiet. Against the current engine the same assertion
// must go red — that pair is the gate.
//
// `failing-list` (W2.12) is the negative control for the *absence* assertion. Same failing route, with
// an empty `.gw-grounds` list injected into the card over CDP before the readings are taken. The claim
// under test is "no grounds list was rendered at all", so a list that exists and holds nothing must
// take that assertion red — which the earlier `length === 0` reading could not see (it reads 0 both
// when the list is absent and when it is present and empty).
//
// `untied` (W6.9) is the favourable route's own positive: every goal grounded, so the report comes
// back `no_unsupported_found` with a two-row provenance — the vault note tied, the file untied — and
// the card must carry the engine's scope sentence, which a pre-W6.9 card swallowed whole.
const INJECT_EMPTY_LIST = CONTROL === 'failing-list';
const FAILING = CONTROL === 'failing' || INJECT_EMPTY_LIST;
const UNTIED = CONTROL === 'untied';
const UNGROUNDED_TITLE = 'Explain the Austro-Hungarian response';
const GROUNDED_TITLE = "Explain Russia's mobilisation";
const UNGROUNDED_DETAIL = CONTROL === 'grounded' || UNTIED ? GROUNDED : UNGROUNDED;
const SOURCE_NOTE = '# July Crisis\n\n' + GROUNDED + '\n';

/** A local OpenAI-compatible fixture that answers a fixed list of replies, in order. */
async function fixture(replies) {
  let call = 0;
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const b of req) raw += b;
    const input = JSON.parse(raw);
    if (input.stream) { res.writeHead(400); res.end('{}'); return; }
    requests.push(input);
    const value = replies[Math.min(call, replies.length - 1)]; call++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'fixture', choices: [{ message: { role: 'assistant', content: JSON.stringify(value) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, requests, url: `http://127.0.0.1:${server.address().port}/v1` };
}

function wholePlan() {
  return { title: 'History revision', summary: 'Prepare for the history exam.',
    branches: [
      { title: 'Causes', summary: 'The July Crisis.', goals: [
        { title: GROUNDED_TITLE, detail: GROUNDED, kind: 'task', offset_days: 14 },
        { title: 'Milestone: causes', detail: GROUNDED, kind: 'milestone', offset_days: 30 }] },
      { title: 'Consequences', summary: 'What followed.', goals: [
        { title: UNGROUNDED_TITLE, detail: UNGROUNDED_DETAIL, kind: 'task', offset_days: 45 },
        { title: 'Milestone: consequences', detail: GROUNDED, kind: 'milestone', offset_days: 60 }] }] };
}

// The staged pipeline: outline first, then one reply per branch. The actor swap sits in the second.
const DRAFT = [
  { title: 'History revision', summary: 'Prepare for the history exam.',
    branches: [{ title: 'Causes', summary: 'The July Crisis.' }, { title: 'Consequences', summary: 'What followed.' }] },
  { goals: [{ title: GROUNDED_TITLE, detail: GROUNDED, kind: 'task', offset_days: 14 },
            { title: 'Milestone: causes', detail: GROUNDED, kind: 'milestone', offset_days: 30 }] },
  { goals: [{ title: UNGROUNDED_TITLE, detail: UNGROUNDED_DETAIL, kind: 'task', offset_days: 45 },
            { title: 'Milestone: consequences', detail: GROUNDED, kind: 'milestone', offset_days: 60 }] },
];

async function runRoute({ app, label, staged, out, scratch }) {
  const profile = path.join(scratch, label, 'profile'), vault = path.join(scratch, label, 'vault');
  await fs.mkdir(profile, { recursive: true }); await fs.mkdir(vault, { recursive: true });
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Disposable grounding fixture\n');
  await fs.writeFile(path.join(vault, 'July Crisis.md'), SOURCE_NOTE);
  const fix = await fixture(staged ? DRAFT : [wholePlan()]);
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant: { provider: 'openai-compatible', base_url: fix.url, key_env: 'FIXTURE_API_KEY', model: 'grounding-fixture', verifier: 'rules' } } }));
  let child, page, log = '';
  const until = async (expr, n = 400) => { for (let i = 0; i < n; i++) { if (await page.js(expr)) return true; await delay(100); } return false; };
  const out_ = {};
  try {
    const port = await freePort();
    child = spawn(path.join(app, 'Contents/MacOS/Integra'), ['--vault', vault, '--open', 'Welcome.md', '--use-mock-keychain', '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FIXTURE_API_KEY: 'fixture-only-no-secret' } });
    child.stdout.on('data', b => log += b); child.stderr.on('data', b => log += b);
    for (let i = 0; i < 400 && !page; i++) { await delay(100); try { const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.url.includes('index.html')); if (t) page = await session(t.webSocketDebuggerUrl); } catch { /* booting */ } }
    assert(page, `${label}: packaged renderer started`);
    assert(await until("!!window.integra?.goals && !!document.querySelector('.cm-content')", 400), `${label}: app ready`);
    await page.js("document.documentElement.dataset.motion='off';true");
    await page.js("document.querySelector('section.goals').hidden&&document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'G',shiftKey:true,bubbles:true}));true");
    assert(await until("!document.querySelector('section.goals').hidden"), `${label}: goals opened`);
    // With AI tab.
    assert(await until("[...document.querySelectorAll('button')].some(b=>/Draft (one )?with AI/.test(b.textContent))"), `${label}: wizard entry`);
    await page.js("[...document.querySelectorAll('button')].find(b=>/Draft (one )?with AI/.test(b.textContent)).click();true");
    assert(await until("!!document.querySelector('.gw textarea')"), `${label}: ai form`);
    // Request text.
    await page.js("document.querySelector('.gw textarea').value='Revise the July Crisis for my history exam';true");
    // Material: add the note through the picker's own search, as a person would (skipped under
    // the `nomaterial` control, where the check must be skipped entirely).
    if (CONTROL !== 'nomaterial') {
      await page.js("(()=>{const s=document.querySelector('.gw-search');s.value='July Crisis';s.dispatchEvent(new Event('input',{bubbles:true}));return true;})()");
      assert(await until("!!document.querySelector('.gw-results .gw-result')"), `${label}: material search hit`);
      await page.js("document.querySelector('.gw-results .gw-result').click();true");
      assert(await until("document.querySelectorAll('.gw-chip').length>=1"), `${label}: material chip added`);
    }
    out_.material = await page.js("[...document.querySelectorAll('.gw-chip')].map(c=>c.textContent)");
    // `untied`: a file joins the note as material, fed through the picker's own hidden file input, so
    // the app's own read path (`readFile`) fills its text and no revision can ride with it.
    if (UNTIED) {
      const file = path.join(scratch, 'untied-source.txt');
      await fs.writeFile(file, '# Readings\n\n' + GROUNDED + '\n');
      const doc = await page.send('DOM.getDocument', { depth: -1 });
      const { nodeId } = (await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' }));
      assert(nodeId, `${label}: the picker has a file input to feed`);
      await page.send('DOM.setFileInputFiles', { nodeId: nodeId, files: [file] });
      assert(await until("document.querySelectorAll('.gw-chip').length>=2", 200), `${label}: the file chip joined the note`);
      await delay(400);                                             // its text is read (file.text() presumably still in flight)
      out_.material = await page.js("[...document.querySelectorAll('.gw-chip')].map(c=>c.textContent)");
    }
    // No problem sets (they would need more provider calls); staging per route.
    await page.js("(()=>{[...document.querySelectorAll('.gw label')].find(e=>e.textContent.includes('Add problem sets')).querySelector('input').checked=false;return true;})()");
    await page.js(`(()=>{[...document.querySelectorAll('.gw label')].find(e=>e.textContent.includes('Save progress between stages')).querySelector('input').checked=${staged ? 'true' : 'false'};return true;})()`);
    await page.js("document.querySelector('.gw form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true");
    const ok = await until("!!document.querySelector('.gw-card') && document.querySelector('.gw-card').textContent.includes('Plan saved')", (CONTROL === 'nomaterial' || CONTROL === 'grounded') ? 120 : 600);
    out_.cardText = await page.js("document.querySelector('.gw-card')?.innerText || ''");
    // `failing-list`: the negative control for the absence assertion below — put an empty grounds list
    // into the card before anything is read, so the reading is about a list that exists and holds
    // nothing rather than about its absence.
    if (INJECT_EMPTY_LIST && ok) {
      await page.js("(()=>{const c=document.querySelector('.gw-card');const u=document.createElement('ul');u.className='gw-grounds';c.appendChild(u);return true;})()");
    }
    // A card present in the DOM but not laid out would still return text; read the boxes so the claim
    // is about what was drawn, not about a node existing.
    const box = sel => `(()=>{const n=document.querySelector(${JSON.stringify(sel)});if(!n)return null;const r=n.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y)};})()`;
    out_.cardRect = await page.js(box('.gw-card'));
    out_.noticeRect = await page.js(box('.gw-grounds'));
    // W2.12: the list's *existence* is a separate reading from its contents — `box()` returns null only
    // for an element that is absent (a present one returns a rectangle, a zero-size one included), and
    // `.gw-grounds li` is empty both when the list is absent and when it is present and holds nothing.
    out_.groundsPresent = await page.js("!!document.querySelector('.gw-grounds')");
    out_.providerCalls = fix.requests.length;
    // The saved plan and the raw report the app fetched — read before the card assertion so a control
    // run records *why* there was no card (a quiet check, or none at all), not only that it was absent.
    const plans = await page.js("window.integra.goals.list()");
    out_.planCount = plans.length;
    if (plans.length) {
      out_.planId = plans[0].id;
      // A failing check rejects; record the rejection instead of letting the eval throw, so the
      // reading is about what the app did with the failure rather than about the probe.
      out_.report = await page.js(`(async()=>{try{return await window.integra.goals.sourceCheck(${JSON.stringify(plans[0].id)});}catch(e){return {rejected:String((e&&e.message)||e)};}})()`);
    }
    if (!ok) out_.wizardText = await page.js("document.querySelector('.gw')?.innerText?.slice(-1200) ?? '<hidden>'");
    assert(ok, `${label}: the "Plan saved" card rendered\n${JSON.stringify(out_, null, 2)}`);
    out_.groundsRendered = await page.js("[...document.querySelectorAll('.gw-grounds li')].map(li=>li.textContent)");
    const png = await page.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(out, `${label}.png`), Buffer.from(png.data, 'base64'));
    // W6.9: the scope sentence is rendered as a live paragraph, not only present in innerText —
    // matched by its own words, since other hints may carry other sentences.
    out_.scopeRect = await page.js("(()=>{const n=[...document.querySelectorAll('.gw-card .g-hint')].find(n=>n.textContent.includes('no revision'));if(!n)return null;const r=n.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)};})()");
    out_.rendererErrors = log.split('\n').filter(l => /\[renderer:(error|warning)\]/.test(l));
    return out_;
  } finally {
    page?.close();
    if (child?.exitCode === null) { const done = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await done; }
    await fs.writeFile(path.join(out, `${label}.log`), log);
    fix.server.closeAllConnections(); fix.server.close();
  }
}

(async () => {
  const app = path.resolve(process.argv[2]);
  const out = path.resolve(process.argv[3] || '/tmp/wf-w23h');
  await fs.mkdir(out, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grounding-'));
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'fake-keychain-'));
  const keychain = path.join(empty, 'test.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'test', keychain]);
  try {
    const result = { app, at: new Date().toISOString(), routes: {} };
    // In the failing mode the route into the plan is irrelevant to the claim (the check never runs),
    // so the plain route alone is driven; the normal mode keeps both, as W2.3h did.
    for (const [label, staged] of (FAILING || UNTIED ? [['plain', false]] : [['plain', false], ['draft', true]])) {
      const r = await runRoute({ app, label, staged, out, scratch });
      // The rendered assertion: the card names the goal the sources do not ground, and not the one they do.
      assert.equal(r.planId && typeof r.planId, 'string', `${label}: a plan was saved`);
      if (FAILING) {
        // W2.11: the check itself failed — the engine cannot answer the op. The claim is what a person
        // reads in the saved card, and which surfaces must NOT be there.
        assert(r.report && typeof r.report.rejected === 'string', `${label}: the direct check call rejected (${JSON.stringify(r.report)})`);
        assert(r.report.rejected.includes('goals.source_check'), `${label}: the rejection names the op that failed (${r.report.rejected})`);
        assert((r.material || []).length >= 1, `${label}: the material was attached, so the check was asked rather than skipped (${JSON.stringify(r.material)})`);
        assert(r.cardText.includes('could not be read against its material'), `${label}: the card carries the unchecked notice\n${(r.cardText || '').slice(-800)}`);
        assert(r.cardText.includes('This is not a pass.'), `${label}: the card says it is not a pass`);
        // W2.12: the claim is that no grounds list exists, not that the list standing there holds
        // nothing. `length === 0` is true of an absent list and of a present empty one, so it cannot
        // guard the claim on its own.
        assert.equal(r.groundsPresent, false, `${label}: no grounds list element was rendered at all (present=${r.groundsPresent}, items=${JSON.stringify(r.groundsRendered)})`);
        assert((r.groundsRendered || []).length === 0, `${label}: and the card names no grounds (${JSON.stringify(r.groundsRendered)})`);
        assert(r.cardRect && r.cardRect.w > 0 && r.cardRect.h > 0, `${label}: the card was laid out (${JSON.stringify(r.cardRect)})`);
      } else if (UNTIED) {
        // W6.9: the report is favourable and its provenance is what the host supplied; the scope
        // sentence must stand in the card a person reads, laid out, not swallowed as quiet.
        assert(r.report && r.report.status === 'no_unsupported_found', `${label}: the engine reported favourable, got ${JSON.stringify(r.report && r.report.status)}`);
        const rows = (r.report && r.report.provenance) || [];
        assert.equal(rows.length, 2, `${label}: two sources in provenance (${JSON.stringify(rows)})`);
        assert(rows.some(p => p.revision && p.path === 'July Crisis.md'), `${label}: the vault note carries the path and revision the host read it at (${JSON.stringify(rows)})`);
        assert(rows.some(p => !p.revision && p.name === 'untied-source.txt'), `${label}: the file rides untied (${JSON.stringify(rows)})`);
        assert(r.cardText.includes('carried no revision'), `${label}: the card carries the engine's scope sentence\n${(r.cardText || '').slice(-800)}`);
        assert(r.cardText.includes('untied-source.txt'), `${label}: and names the untied source on screen`);
        assert(r.cardRect && r.cardRect.w > 0 && r.cardRect.h > 0, `${label}: the card was laid out (${JSON.stringify(r.cardRect)})`);
        assert(r.scopeRect && r.scopeRect.w > 0 && r.scopeRect.h > 0, `${label}: the scope sentence was laid out (${JSON.stringify(r.scopeRect)})`);
      } else {
      assert(r.report && r.report.status === 'unresolved', `${label}: the engine reported unresolved, got ${JSON.stringify(r.report && r.report.status)}`);
      assert.equal(r.report.judge, 'local-entailment', `${label}: the bundled model decided it`);
      const titles = r.report.unsupported.map(u => u.title);
      assert(titles.includes(UNGROUNDED_TITLE), `${label}: the actor-swap goal is flagged (${JSON.stringify(titles)})`);
      assert(!titles.includes(GROUNDED_TITLE), `${label}: the grounded goal is not flagged`);
      assert(r.cardText.includes(UNGROUNDED_TITLE), `${label}: the rendered card names it`);
      assert(r.cardRect && r.cardRect.w > 0 && r.cardRect.h > 0, `${label}: the card was laid out (${JSON.stringify(r.cardRect)})`);
      assert(r.noticeRect && r.noticeRect.w > 0 && r.noticeRect.h > 0, `${label}: the notice list was laid out (${JSON.stringify(r.noticeRect)})`);
      }
      result.routes[label] = r;
      console.log(`ok ${label}: card names "${UNGROUNDED_TITLE}"; notes rendered: ${JSON.stringify(r.groundsRendered)}`);
    }
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ passed: true, out, statuses: Object.fromEntries(Object.entries(result.routes).map(([k, v]) => [k, (v.report && v.report.status) || (v.report && v.report.rejected ? 'rejected' : 'none')])) }));
  } finally {
    execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
    await fs.rm(scratch, { recursive: true, force: true }); await fs.rm(empty, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
