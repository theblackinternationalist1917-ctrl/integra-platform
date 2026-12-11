#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's plan sharing, end to end, in two real app instances over CDP: one person exports
 * a plan they have been using, another imports it and takes a problem set with no AI.
 *
 *   node bench/gui_share.js [--label <name>]
 *
 * The system dialogs (confirm, save, open) cannot be clicked over CDP, so they are replaced from
 * the main process's inspector with ones that answer yes and record what they would have shown.
 * Each instance has a throwaway vault and profile. Checks:
 *   sender: the card menu offers Export; the confirmation names what goes and what is left out;
 *     the file holds no progress, notes, request or paths; a script attached to a goal stays home.
 *     the plan's ⋯ exports too.
 *   recipient: Import from an empty Goals; the confirmation says where files go; the plan opens,
 *     dated from today, all open; files land in a new folder (not the one already there);
 *     a material opens in the editor; the page never holds a key; a set passes with no AI;
 *     a file opened from Finder is confirmed the same way and opens its plan; a damaged one is
 *     refused in words; any other kind of file is left alone.
 * Screenshots go to bench/results/gui-share-<label>/.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { launch, delay, GUI } = require('./gui_cdp');
const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-share-${LABEL}`);
const { GoalStore } = require(path.join(GUI, 'src/main/goals/store.js'));
const walk = function* (nodes) { for (const n of nodes || []) { yield n; yield* walk(n.children); } };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-share-'));
  const make = async (dir) => { await fsp.mkdir(dir, { recursive: true }); return dir; };
  const [vaultA, vaultB, profileA, profileB, outside] = await Promise.all(['sender-vault', 'recipient-vault', 'sender-profile', 'recipient-profile', 'outside'].map((d) => make(path.join(scratch, d))));
  const shared = path.join(scratch, 'Biochem.integraplan');
  const assistant = { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', key_env: 'DEMO_API_KEY', model: 'synthetic-demo', verifier: 'rules' };
  for (const [vault, profile] of [[vaultA, profileA], [vaultB, profileB]]) {
    await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nA scratch vault.\n');
    await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant } }));
  }
  await fsp.mkdir(path.join(vaultB, 'Biochem')); // already taken in the recipient's vault
  await fsp.writeFile(path.join(vaultA, 'Enzymes.md'), '# Enzymes\n\nPepsin works in the stomach.\n');
  await fsp.writeFile(path.join(outside, 'Kinetics.pdf'), execFileSync('/usr/sbin/cupsfilter', ['-m', 'application/pdf', path.join(vaultA, 'Enzymes.md')], { stdio: ['ignore', 'pipe', 'ignore'] }));
  await fsp.writeFile(path.join(outside, 'setup.command'), '#!/bin/sh\necho hi\n', { mode: 0o755 });

  // The sender's plan, a week in: one goal done with a note, a set passed, a set waiting with a spare.
  const store = new GoalStore(profileA);
  const plan = await store.save({ title: 'Biochem', mode: 'ai', offline: true, request: 'my secret request', points: true, children: [
    { title: 'Read the enzyme notes', due: iso(new Date(Date.now() - 3 * 864e5)), status: 'done', note: 'private thoughts', children: [] },
    { title: 'Check enzymes', kind: 'problems', due: `${iso(new Date(Date.now() + 4 * 864e5))}T09:30` },
    { title: 'Check kinetics', kind: 'problems' },
  ] });
  await store.update(plan.id, (p) => {
    const [read, one, two] = [...walk(p.children)];
    p.created = Date.now() - 7 * 864e5;
    read.materials = [{ path: 'Enzymes.md', name: 'Enzymes.md', vault: vaultA }, { path: path.join(outside, 'Kinetics.pdf'), name: 'Kinetics.pdf', external: true },
      { path: path.join(outside, 'setup.command'), name: 'setup.command', external: true }];
    one.set = { id: 's1', created: 1, difficulty: 'standard', problems: [
      { id: 'q1', type: 'choice', prompt: 'Where does pepsin work?', choices: ['Mouth', 'Stomach', 'Colon'], answer: 1, explanation: '' },
      { id: 'q2', type: 'numeric', prompt: 'At [S] = Km the rate is what fraction of Vmax?', answer: 0.5, tolerance: 0.01, explanation: '' }] };
    one.spare = { id: 's2', created: 1, difficulty: 'standard', problems: [{ id: 'q1', type: 'choice', prompt: 'Pepsin is a…', choices: ['Protease', 'Lipase'], answer: 0, explanation: '' }] };
    two.attempts = [{ id: 'a1', at: 1, problems: [{ id: 'q1', type: 'numeric', prompt: 'Km is in which unit, mM or s? Type 1 for mM.', answer: 1, tolerance: 0 }], answers: { q1: '1' }, results: { q1: { correct: true } }, disputes: [], score: 1, total: 1, pass: true }];
    two.status = 'done';
  });
  await store.saveMaterial(plan.id, [{ name: 'Lecture 3', text: 'Enzymes lower activation energy.' }]);

  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'share.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'share', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'share', keychain]);
  const apps = [];
  try {
    // --- the sender --------------------------------------------------------------------------------
    const a = await launch('sender', { openGoals: true, vault: vaultA, profile: profileA, engine, keychain, answers: { save: shared }, out: OUT });
    apps.push(a);
    await a.until("document.querySelectorAll('.gh-card:not(.gh-new)').length === 1");
    await a.page.js(`(() => { const c = document.querySelector('.gh-card:not(.gh-new)'); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 })); return true; })()`);
    await a.until("!!document.querySelector('.ex-menu')");
    const items = await a.page.js("[...document.querySelectorAll('.ex-menu-item')].map((b) => b.textContent)");
    check('a plan card’s menu offers Export to share', items.some((t) => t.startsWith('Export to share')), items.join(' · '));
    await a.shot('01-sender-menu');
    await a.clickText('.ex-menu-item', 'Export to share');
    await a.until("document.querySelector('.gv-toast')?.textContent.startsWith('Exported')", 10000);
    const [confirmOut, save] = await a.dialogs();
    check('the sender is asked first, then chooses where it goes', confirmOut?.kind === 'confirm' && save?.kind === 'save' && save.defaultPath.endsWith('Biochem.integraplan'), `${confirmOut?.message} → ${save?.defaultPath}`);
    check('the confirmation names what goes and what stays', /3 problem sets with answers/.test(confirmOut.detail) && /Enzymes\.md, Kinetics\.pdf/.test(confirmOut.detail)
      && /Not included: your progress/.test(confirmOut.detail) && /Left out: setup\.command/.test(confirmOut.detail), confirmOut.detail.replace(/\n+/g, ' ⏎ '));
    check('the page says it was exported', await a.page.js("document.querySelector('.gv-toast').textContent"), await a.page.js("document.querySelector('.gv-toast').textContent"));
    const text = zlib.gunzipSync(await fsp.readFile(shared)).toString();
    // The same from the plan's own ⋯, on its map.
    await a.page.js("document.querySelector('.gh-card:not(.gh-new)').click()");
    await a.until("document.querySelectorAll('.gm-node').length >= 3");
    await a.page.js("document.querySelector('button[title=\"Plan settings\"]').click()");
    await a.until("!!document.querySelector('.gv-menu')");
    await a.clickText('.gv-menu .g-link', 'Export to share');
    let saves = 0;
    for (let t = 0; t < 50 && saves < 2; t++) { await delay(100); saves = (await a.dialogs()).filter((d) => d.kind === 'save').length; }
    check('the plan\u2019s ⋯ exports too', saves === 2);
    await a.page.js("document.querySelector('button[title=\"Plan settings\"]').click()");
    await a.until("!!document.querySelector('.gv-menu')");
    const [ex, del] = await a.page.js("[...document.querySelectorAll('.gv-menu-actions .g-link')].map((l) => l.getBoundingClientRect().left)");
    check('…as its own link, apart from Delete', del - ex > 100, `${Math.round(del - ex)} px apart`);
    await a.shot('01b-sender-settings');
    const leaks = ['my secret request', 'private thoughts', scratch, os.userInfo().username, '"attempts"', '"status"', 'echo hi'].filter((s) => text.includes(s));
    check('the file holds no progress, notes, request, paths or script', !leaks.length, leaks.length ? `leaks: ${leaks.join(', ')}` : `${(fs.statSync(shared).size / 1024).toFixed(1)} KB`);

    // --- the recipient -------------------------------------------------------------------------------
    const b = await launch('recipient', { openGoals: true, vault: vaultB, profile: profileB, engine, keychain, answers: { open: shared }, out: OUT });
    apps.push(b);
    check('an empty Goals offers Import a plan', await b.until("[...document.querySelectorAll('.gh-invite-row button')].some((x) => x.textContent === 'Import a plan')"));
    await b.shot('02-recipient-invite');
    await b.clickText('.gh-invite-row button', 'Import a plan');
    const opened = await b.until("document.querySelectorAll('.gm-node').length >= 3", 10000);
    const [pick, confirmIn] = await b.dialogs();
    check('the recipient picks the file, then is told what it adds and where', pick?.kind === 'open' && confirmIn?.message === 'Add “Biochem” to your plans?'
      && /2 files, saved to a new folder “Biochem 2” in recipient-vault/.test(confirmIn.detail) && /made by someone else/.test(confirmIn.detail), confirmIn?.detail.replace(/\n+/g, ' ⏎ '));
    check('the imported plan opens on its map', opened, await b.page.js("document.querySelector('.gv-toast')?.textContent || ''"));
    await b.shot('03-recipient-map');
    const files = await fsp.readdir(path.join(vaultB, 'Biochem 2')).catch(() => []);
    check('files land in a new folder, not the one already there', files.sort().join(',') === 'Enzymes.md,Kinetics.pdf' && !(await fsp.readdir(path.join(vaultB, 'Biochem'))).length, files.join(', '));
    check('no script arrived anywhere', !execFileSync('/usr/bin/find', [vaultB, profileB, '-name', '*.command']).toString().trim());
    const [got] = await Promise.all((await fsp.readdir(path.join(profileB, 'goals', 'plans'))).map(async (f) => JSON.parse(await fsp.readFile(path.join(profileB, 'goals', 'plans', f), 'utf8'))));
    const goals = [...walk(got.children)];
    check('everything starts open, with no one else’s attempts or notes', goals.every((g) => g.status === 'open' && !g.attempts.length && !g.note) && !got.request);
    // The sender started 7 days ago, with these due 4 and 11 days in: the recipient starts today.
    check('dates count from today, as they did from the sender’s start', goals[0].due === iso(new Date(Date.now() + 4 * 864e5)) && goals[1].due === `${iso(new Date(Date.now() + 11 * 864e5))}T09:30`, `${goals[0].due}, ${goals[1].due}`);
    check('every set the sender was given arrives, the attempted one too', goals[1].set && goals[1].spare && goals[2].set?.problems.length === 1);

    // A material opens in the editor.
    await b.page.js("(() => { [...document.querySelectorAll('.gm-node')].find((n) => n.textContent.includes('Read the enzyme notes')).querySelector('.gm-hit').click(); return true; })()");
    await b.until("!!document.querySelector('.gm-item-open')");
    await b.clickText('.gm-item-open', 'Enzymes.md');
    check('an attached note opens in Integra', await b.until("document.querySelector('.cm-content')?.textContent.includes('Pepsin works in the stomach')"));
    await b.shot('04-recipient-material');

    // A set taken with no AI: the page has no key; the right answers pass.
    check('the page never holds a key', await b.page.js(`window.integra.goals.list().then(([p]) => {
      const all = []; const go = (ns) => ns.forEach((n) => { all.push(n); go(n.children); }); go(p.children);
      return all.filter((n) => n.set).every((n) => n.set.problems.every((q) => !('answer' in q)) && !('spare' in n)); })`));
    await b.page.js("(() => { [...document.querySelectorAll('.gm-node')].find((n) => n.textContent.includes('Check enzymes')).querySelector('.gm-hit').click(); return true; })()");
    await b.until("[...document.querySelectorAll('.gd-section .g-primary')].some((x) => x.textContent.startsWith('Start'))");
    await b.clickText('.gd-section .g-primary', 'Start');
    await b.until("!!document.querySelector('.gq-card')");
    await b.page.js("document.querySelectorAll('.gq-choice')[1].click()");
    await delay(200);
    await b.clickText('.gq-foot .g-primary', 'Next');
    await delay(350);
    await b.page.js("(() => { const f = document.querySelector('.gq-answer'); f.focus(); f.value = '1/2'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await delay(200);
    await b.clickText('.gq-foot .g-primary', 'Submit');
    await b.until("!!document.querySelector('.gq-verdict')", 10000);
    const verdict = await b.page.js("document.querySelector('.gq-verdict')?.textContent");
    check('an imported set is graded here, with no AI, and passes', verdict === 'Passed', verdict);
    await b.shot('05-recipient-passed');

    // Opened from Finder: the same confirmation, then Goals at the new plan.
    const finder = (file) => b.main.js(`(() => { const { app } = process.mainModule.require('electron'); const e = { prevented: false, preventDefault() { this.prevented = true; } }; app.emit('open-file', e, ${JSON.stringify(file)}); return e.prevented; })()`);
    const before = (await b.dialogs()).length;
    check('a plan file opened from Finder is Integra\u2019s to handle', await finder(shared));
    await b.until("window.integra.goals.list().then((ps) => ps.length === 2)", 10000);
    const plans = await b.page.js('window.integra.goals.list()');
    const confirmFinder = (await b.dialogs())[before];
    const fresh = plans.find((p) => p.id !== got.id);
    check('…confirmed first, then Goals opens at the new plan', confirmFinder?.message === 'Add “Biochem” to your plans?' && /“Biochem 3”/.test(confirmFinder.detail)
      && await b.until(`document.querySelector('.gv-title, [contenteditable]') && [...document.querySelectorAll('.gm-node')].length >= 3 && localStorage.getItem('integra:goals:plan') === ${JSON.stringify(fresh?.id)}`, 5000),
    confirmFinder?.detail.split('\n').find((l) => l.includes('files')));
    const junk = path.join(scratch, 'Not a plan.integraplan');
    await fsp.writeFile(junk, 'PK\u0003\u0004 definitely not gzip');
    await finder(junk);
    await b.until(`globalThis.__never, false`, 1500);
    const warning = (await b.dialogs()).at(-1);
    check('a damaged file from Finder is refused in words, and nothing is added', warning?.message === '“Not a plan.integraplan” was not imported' && /not an Integra plan/.test(warning.detail)
      && (await b.page.js('window.integra.goals.list()')).length === 2, warning?.detail);
    check('any other kind of file is left alone', !(await finder(path.join(vaultB, 'Welcome.md'))));
    for (const x of apps) { const errors = x.errors(); check(`no renderer errors or warnings (${x.name})`, !errors.length, errors.slice(0, 3).join(' | ')); }
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    for (const x of apps) { x.page?.close(); x.main?.close(); try { process.kill(-x.child.pid); } catch { /* gone */ } }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-share-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
