#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's community plans, end to end: a local copy of the hub repository (Integra Plans),
 * served over HTTP as GitHub would serve it, and the real app reading it over CDP.
 *
 *   node bench/gui_community.js [--label <name>]
 *
 * Checks: the Community page lists the hub's plans and searches them; a file changed after review
 * is refused; Add goes through the import confirmation, which names the hub and the author; a plan
 * file shared directly is recognised as listed, or warned about as removed; Publish saves the file
 * under the name the hub expects and opens GitHub's upload page; the hub's own pull-request check
 * refuses someone else's plan name and passes a new one; after the merge, the list shows it; the
 * hub's copy of Integra's import checks is the same file.
 * Screenshots go to bench/results/gui-community-<label>/.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launch, delay, GUI } = require('./gui_cdp');

const HUB_REPO = '/Users/anonymous/Documents/Integra Plans';
const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-community-${LABEL}`);
const { GoalStore } = require(path.join(GUI, 'src/main/goals/store.js'));
const share = require(path.join(GUI, 'src/main/goals/share.js'));
const sha = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

/** A plan file made the way Integra makes one. */
async function planFile(dir, title, summary) {
  const store = new GoalStore(dir);
  const saved = await store.save({ title, summary, mode: 'ai', offline: true, children: [
    { title: 'Read about enzymes', detail: 'Chapter 3' }, { title: 'Check yourself', kind: 'problems' }] });
  await store.update(saved.id, (p) => {
    p.children[1].set = { id: 's', difficulty: 'standard', problems: [{ id: 'q1', type: 'choice', prompt: 'Where does pepsin work?', choices: ['Mouth', 'Stomach'], answer: 1 }] };
  });
  return share.encode((await share.pack(await store.raw(saved.id), [])).pkg);
}

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-community-'));
  const hub = path.join(scratch, 'hub');
  execFileSync('/usr/bin/rsync', ['-a', '--exclude', '.git', `${HUB_REPO}/`, `${hub}/`]);
  const listed = await planFile(path.join(scratch, 'm1'), 'Biochem basics', 'Enzymes and kinetics in four weeks');
  const removed = await planFile(path.join(scratch, 'm2'), 'Miracle cures', 'Misleading');
  await fsp.writeFile(path.join(hub, 'plans', 'biochem-basics.integraplan'), listed);
  await fsp.writeFile(path.join(hub, 'removed.json'), JSON.stringify([{ id: 'miracle-cures', sha256: sha(removed), title: 'Miracle cures', reason: 'misleading health claims' }]));
  const index = (author) => execFileSync('node', ['scripts/build-index.js', '--author', author], { cwd: hub, encoding: 'utf8' });
  index('alice');
  const directListed = path.join(scratch, 'from-a-friend.integraplan');
  const directRemoved = path.join(scratch, 'miracle-cures.integraplan');
  await fsp.writeFile(directListed, listed);
  await fsp.writeFile(directRemoved, removed);

  // The hub, served as raw.githubusercontent.com serves a repository; `tamper` swaps a plan's bytes.
  let tamper = false;
  const server = http.createServer(async (req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    try {
      let body = await fsp.readFile(path.join(hub, rel));
      if (tamper && rel.startsWith('plans/')) body = Buffer.concat([body, Buffer.from('!')]);
      res.writeHead(200, { 'content-length': body.length }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const registry = `http://127.0.0.1:${server.address().port}/`;

  const vault = path.join(scratch, 'vault');
  const profile = path.join(scratch, 'profile');
  const saves = path.join(scratch, 'saved');
  for (const d of [vault, profile, saves]) await fsp.mkdir(d, { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', key_env: 'DEMO_API_KEY', model: 'synthetic-demo', verifier: 'rules' } } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'community.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'c', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'c', keychain]);
  let app;
  try {
    app = await launch('reader', { openGoals: true, vault, profile, engine, keychain, out: OUT, answers: { saveDir: saves },
      env: { INTEGRA_PLAN_HUB: 'integra-test/integra-plans', INTEGRA_PLAN_REGISTRY: registry } });
    const { js } = app.page;
    const plans = () => js('window.integra.goals.list().then((p) => p.length)');
    const lastDialog = async (kind = 'confirm') => (await app.dialogs()).filter((d) => d.kind === kind).at(-1);

    check('the hub checks plans with Integra\u2019s own import checks, unchanged', fs.readFileSync(path.join(HUB_REPO, 'scripts/share.js'), 'utf8') === fs.readFileSync(path.join(GUI, 'src/main/goals/share.js'), 'utf8'),
      'Integra Plans/scripts/share.js must be a copy of Integra GUI/src/main/goals/share.js');

    // --- browsing ----------------------------------------------------------------------------------
    check('an empty Goals points to plans others have shared', await app.clickText('.gh-invite .g-link', 'browse plans others have shared'));
    const listedOk = await app.until("document.querySelectorAll('.gc-card').length === 1");
    const card = await js("(() => { const c = document.querySelector('.gc-card'); return c && c.innerText.replace(/\\n+/g, ' | '); })()");
    check('the Community page lists the hub’s plans, with who made them', listedOk && /Biochem basics \| by @alice/.test(card) && /2 goals · 1 problem set · works without AI/.test(card), card);
    check('a removed plan is not listed', !(await js("document.body.innerText.includes('Miracle cures')")));
    await app.shot('01-community');
    const search = async (text) => { await js(`(() => { const s = document.querySelector('.gc-search'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); return true; })()`); await delay(150); return js("[document.querySelectorAll('.gc-card').length, document.querySelector('.gc-status').textContent]"); };
    const [hits] = await search('enzymes');
    const [none, said] = await search('knitting');
    check('search finds plans by what they are about', hits === 1 && none === 0 && said === '0 plans match.', said);
    await search('');

    // --- adding: only the reviewed file ---------------------------------------------------------------
    tamper = true;
    await app.clickText('.gc-add', 'Add');
    await app.until("!document.querySelector('.gc-add').textContent.startsWith('Add')", 5000);
    const refused = await js("document.querySelector('.gc-add').textContent");
    check('a file changed after its review is refused', /not the file that was reviewed/.test(refused) && await plans() === 0, refused);
    tamper = false;
    await app.until("document.querySelector('.gc-add').textContent === 'Add'", 7000);
    await app.clickText('.gc-add', 'Add');
    const added = await app.until("document.querySelectorAll('.gm-node').length >= 2", 10000);
    const confirm = await lastDialog();
    check('Add confirms first, naming the hub and the author', /^From the community hub: “Biochem basics” by @alice, reviewed/.test(confirm?.detail || ''), confirm?.detail.split('\n')[0]);
    check('the added plan opens on its map', added && await plans() === 1, await js("document.querySelector('.gv-toast')?.textContent"));
    await app.shot('02-added');

    // --- plan files shared directly --------------------------------------------------------------------
    const importFrom = async (file) => { await app.answer({ open: file }); await js("window.integra.goals.importPlan().then(() => true, (e) => e.message)"); await delay(300); return lastDialog(); };
    const warned = await importFrom(directRemoved);
    check('a file the hub removed is warned about, with the reason, and Cancel is the default', warned?.type === 'warning' && /was removed from the community hub/.test(warned.message)
      && /misleading health claims/.test(warned.detail) && warned.buttons[0] === 'Cancel' && await plans() === 1, warned?.message);
    const known = await importFrom(directListed);
    check('a file that matches a listed plan says where it is from', /^From the community hub: “Biochem basics” by @alice/.test(known?.detail || '') && await plans() === 2, known?.detail.split('\n')[0]);

    // --- publishing: saved for GitHub, checked by the hub, listed after the merge -----------------------
    const cardOf = (title) => `[...document.querySelectorAll('.gh-card:not(.gh-new)')].find((c) => c.querySelector('.gh-title')?.textContent === ${JSON.stringify(title)})`;
    const publish = async (title) => {
      await app.clickText('.gv-tab', 'Plans');
      await app.until(`!!${cardOf(title)}`);
      await js(`(() => { ${cardOf(title)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 })); return true; })()`);
      await app.until("!!document.querySelector('.ex-menu')");
      await app.clickText('.ex-menu-item', 'Publish to the community');
      await app.until("document.querySelector('.gv-toast')?.textContent.startsWith('Saved')", 8000);
      return path.join(saves, path.basename((await lastDialog('save')).defaultPath));
    };
    const prCheck = (file, author) => {
      const pr = fs.mkdtempSync(path.join(scratch, 'pr-'));
      fs.mkdirSync(path.join(pr, 'plans'));
      fs.copyFileSync(file, path.join(pr, 'plans', path.basename(file)));
      return spawnSync('node', ['scripts/check.js', '--author', author, '--plans', pr, `added:plans/${path.basename(file)}`], { cwd: hub, encoding: 'utf8' });
    };
    const first = await publish('Biochem basics');
    const ask = (await app.dialogs()).filter((d) => d.kind === 'confirm').at(-1);
    const opened = (await app.dialogs()).filter((d) => d.kind === 'external').at(-1);
    check('Publish says it goes public under the author’s GitHub name, then opens GitHub’s upload page', /public GitHub repository/.test(ask?.detail || '')
      && opened?.url === 'https://github.com/integra-test/integra-plans/upload/main/plans', opened?.url);
    check('the file is saved under the name the hub expects, and shown in Finder', path.basename(first) === 'biochem-basics.integraplan' && fs.existsSync(first)
      && (await app.dialogs()).some((d) => d.kind === 'finder' && d.file === first), path.basename(first));
    const taken = prCheck(first, 'bob');
    check('the hub’s check refuses someone else’s plan name', taken.status === 1 && /published by @alice/.test(taken.stdout), taken.stdout.split('\n').find((l) => l.includes('❌')));
    // Renamed the way a person would: on its map, in the title.
    await js(`${cardOf('Biochem basics')}.click()`);
    await app.until("!document.querySelector('.gv-title').readOnly");
    await js("(() => { const t = document.querySelector('.gv-title'); t.value = 'Enzyme drills'; t.dispatchEvent(new Event('input')); return true; })()");
    await delay(900);
    const second = await publish('Enzyme drills');
    const ready = prCheck(second, 'bob');
    check('a new plan passes the hub’s check', ready.status === 0 && /Ready for review/.test(ready.stdout) && /Enzyme drills/.test(ready.stdout), ready.stdout.split('\n').find((l) => l.includes('✅')));
    fs.copyFileSync(second, path.join(hub, 'plans', path.basename(second)));
    index('bob');
    await app.clickText('.gv-tab', 'Community');
    const merged = await app.until("document.querySelectorAll('.gc-card').length === 2", 8000);
    check('after the merge, the list shows it under its author', merged && await js("document.body.innerText.includes('by @bob')"));
    await app.shot('03-after-merge');
    const errors = app.errors();
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    app?.page?.close(); app?.main?.close();
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    server.close();
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-community-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
