#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's courses, end to end, in the real app over CDP — taken the way a learner takes one.
 *
 *   node bench/gui_courses.js [--label <name>]
 *
 * Runs on a throwaway vault and profile with the engine from this repo (no AI is used: a course is
 * played back by Integra alone). Checks: the shelf offers the sample; its page lists units and
 * opens only the first lesson; a lesson steps through reading, a figure whose sliders move the
 * drawing and its readout, a "set" check answered wrong then right by moving sliders, and a choice
 * check by number key; the finished lesson leads to the next; a practice set is handed in, passed
 * and opens the next unit; progress is on disk and the page never received an answer key; both
 * palettes render; Escape backs out a layer at a time; no renderer errors.
 * Screenshots go to bench/results/gui-courses-<label>/.
 */
const { execFileSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'demo'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-courses-${LABEL}`);
const ID = 'sample-ratios-rates-growth';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-courses-'));
  const vault = path.join(scratch, 'vault');
  const profile = path.join(scratch, 'profile');
  for (const d of [vault, profile]) await fsp.mkdir(d, { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', key_env: 'DEMO_API_KEY', model: 'synthetic-demo', verifier: 'rules' } } }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'courses.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'c', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'c', keychain]);
  let app;
  try {
    const saves = path.join(scratch, 'saved');
    await fsp.mkdir(saves);
    app = await launch('learner', { openGoals: true, vault, profile, engine, keychain, out: OUT, answers: { saveDir: saves } });
    const { js, send } = app.page;
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
    const text = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    const go = () => js("(() => { const b = [...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop(); if (!b || b.disabled) return false; b.click(); return true; })()");
    const goLabel = () => js("[...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop()?.textContent");
    const slide = (index, value) => js(`(() => { const r = document.querySelectorAll('.cl:not([hidden]) .cf-range')[${index}]; if (!r) return false; r.value = ${value}; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const typeAnswer = (value) => js(`(() => { const i = document.querySelector('.cl:not([hidden]) .cq-input'); if (!i) return false; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const key = (k) => js(`document.querySelector('.cl:not([hidden])').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true })), true`);
    const feedback = async () => { await app.until("!!document.querySelector('.cl:not([hidden]) .cq-feedback')", 5000); return js("document.querySelector('.cl:not([hidden]) .cq-feedback')?.className"); };

    // --- the shelf and the course page -------------------------------------------------------------
    check('the Plans page has a Courses shelf offering the sample', await app.until("[...document.querySelectorAll('.cs .gh-new')].some((b) => b.textContent.includes('Try the sample course'))"));
    await app.clickText('.cs .gh-new', 'Try the sample course');
    check('the sample opens on its own page', await app.until("document.querySelector('.ch-title')?.textContent === 'Ratios, Rates and Growth'"));
    check('the page lists three units and eight items', await js("document.querySelectorAll('.ch-unit').length === 3 && document.querySelectorAll('.ch-item').length === 8"));
    check('only the first lesson is open; the rest wait', await js("document.querySelectorAll('.ch-item.is-next').length === 1 && document.querySelectorAll('.ch-item.is-locked').length === 7"));
    await app.shot('01-course-page');

    // --- lesson 1 ------------------------------------------------------------------------------------
    await js("document.querySelector('.ch-go').click(), true");
    check('Start opens the first lesson at step 1', await app.until("document.querySelector('.cl:not([hidden]) .cl-title')?.textContent === 'A ratio is a comparison'") && (await text('.cl:not([hidden]) .cl-count')) === '1 of 5');
    await app.shot('02-lesson-read');
    await go();
    check('a figure step draws the balance', await app.until("!!document.querySelector('.cl:not([hidden]) .cf-flat-svg .cf-beam') && document.querySelectorAll('.cl:not([hidden]) .cf-flat-weight').length === 2"));
    const before = await text('.cl:not([hidden]) .cf-corner.is-readout');
    const beamBefore = await js("document.querySelector('.cl:not([hidden]) .cf-beam path')?.getAttribute('d')");
    await slide(0, 6); await delay(700);
    const after = await text('.cl:not([hidden]) .cf-corner.is-readout');
    const beamAfter = await js("document.querySelector('.cl:not([hidden]) .cf-beam path')?.getAttribute('d')");
    check('moving a slider changes the readout and tilts the beam', before !== after && beamBefore !== beamAfter, `${before} → ${after}`);
    await app.shot('03-lesson-figure');
    await go();
    check('a check holds the button until answered', (await goLabel()) === 'Check');
    await slide(0, 3); await slide(1, 3);
    await go();
    check('a wrong setting is marked wrong', /is-wrong/.test(await feedback() || ''));
    check('…and the lesson does not move on', await js("[...document.querySelectorAll('.cl:not([hidden]) .cl-go')].pop().disabled"));
    await app.shot('04-check-wrong');
    await app.clickText('.cl:not([hidden]) .cq-feedback .g-secondary', 'Try again');
    await slide(0, 6); await slide(1, 2);
    await go();
    check('the right setting is marked right', /is-right/.test(await feedback() || ''));
    await app.shot('05-check-right');
    await go(); await go();
    await key('2');
    await go();
    check('a choice answered with the number key is right', /is-right/.test(await feedback() || ''));
    check('the last step says Finish', (await goLabel()) === 'Finish');
    await go();
    check('finishing shows the lesson complete', await app.until("!!document.querySelector('.cl:not([hidden]) .cl-done')"));
    check('…with first-time checks counted', (await text('.cl:not([hidden]) .cl-done-text')) === '1 of 2 checks right first time.');
    check('…and offers the next lesson', /Next: Scaling a ratio/.test(await goLabel() || ''));
    await app.shot('06-lesson-done');

    // --- lesson 2 and the practice set ------------------------------------------------------------------
    await go();
    check('Next opens the second lesson', await app.until("document.querySelector('.cl:not([hidden]) .cl-title')?.textContent === 'Scaling a ratio'"));
    await go();
    await typeAnswer('15/2'); await go();
    check('a fraction counts as a number', /is-right/.test(await feedback() || ''));
    await go(); await key('2'); await go(); await feedback(); await go();
    await app.until("!!document.querySelector('.cl:not([hidden]) .cl-done')");
    await go();
    check('the practice set opens after the lessons', await app.until("document.querySelector('.cp:not([hidden]) .cl-title')?.textContent === 'Practice: ratios' && document.querySelector('.cl:not(.cp)').hidden"));
    check('a read question withholds the value it asks for', !/Right turn/.test(await text('.cp:not([hidden]) .cf-corner.is-readout') || ''));
    await app.shot('07-practice-read');
    await typeAnswer('12'); await go();
    await slide(0, 4); await slide(1, 6); await go();
    await key('2'); await go();
    await typeAnswer('4'); await go();
    await key('3');
    await app.shot('08-practice-last');
    await go();
    check('handing in marks the whole set: 5 of 5, passed', await app.until("document.querySelector('.cp:not([hidden]) .cp-score.is-pass') && document.querySelector('.cp-words p')?.textContent.startsWith('5 of 5')", 6000));
    await app.shot('09-practice-passed');
    check('passing offers the next unit', /Next: Stocks and flows/.test(await goLabel() || ''));

    // --- what was kept, and what the page was given --------------------------------------------------------
    const progress = JSON.parse(await fsp.readFile(path.join(profile, 'goals', 'progress', `${ID}.json`), 'utf8'));
    check('progress is on disk: two lessons done, the set passed', progress.lessons['ratio-balance']?.done && progress.lessons['ratio-scaling']?.done && progress.practice['ratios-practice']?.passed);
    check('the course file holds no one’s progress', !/"lessons"|"checks"/.test(await fsp.readFile(path.join(profile, 'goals', 'courses', `${ID}.json`), 'utf8')));
    check('the page never receives an answer key', !(await js(`window.integra.courses.open(${JSON.stringify(ID)}).then((r) => JSON.stringify(r.course).includes('"answer"'))`)));

    // --- the tank, in the dark palette -------------------------------------------------------------------
    await go();
    await app.until("document.querySelector('.cl:not([hidden]) .cl-title')?.textContent === 'Stocks and flows' && document.querySelector('.cp').hidden");
    await go();
    await js("document.documentElement.dataset.palette = 'dark', true");
    await slide(2, 12); await delay(800);
    check('the tank fills as time runs', await js("!!document.querySelector('.cl:not([hidden]) .cf-water')"));
    await app.shot('10-tank-dark');
    await key('Escape');
    await app.until("document.querySelector('.cl:not([hidden])') === null", 3000);
    check('Escape closes the lesson back to the course page', await js("!document.querySelector('.ch-host').hidden && !document.querySelector('.cl:not([hidden])')"));
    check('…which now shows three done and the next lesson up', await js("document.querySelectorAll('.ch-item.is-done').length === 3 && document.querySelector('.ch-item.is-next .ch-item-title')?.textContent === 'Stocks and flows'"));
    await app.shot('11-course-page-dark');
    await js("document.documentElement.dataset.palette = '', true");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true");
    check('Escape again returns to the shelf, with the course card part done', await app.until("document.querySelector('.ch-host').hidden && document.querySelector('.cs-card .cs-count')?.textContent === '3 of 8'", 4000));
    await app.shot('12-shelf');

    // --- a curriculum written with AI (the synthetic engine stands in for the model) ------------------------
    check('the shelf offers to write a curriculum with AI', await app.clickText('.cs .gh-new', 'Write a curriculum with AI'));
    check('…which opens the wizard on its Curriculum tab', await app.until("document.querySelector('.gw-tab.is-on')?.textContent === 'Curriculum' && !!document.querySelector('.gw textarea')", 5000));
    check('the plan tabs are still there beside it', await js("[...document.querySelectorAll('.gw-tab')].map((t) => t.textContent).join() === 'By hand,With AI,Curriculum'"));
    await js("(() => { const t = document.querySelector('.gw textarea'); t.value = 'Adding and balancing'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await app.shot('13-curriculum-wizard');
    await app.clickText('.gw .g-primary', 'Plan the curriculum');
    check('an editable outline appears before any lessons are written', await app.until("document.querySelectorAll('.cw-outline-unit').length === 2", 30000));
    check('the draft is saved before approval', await js("window.integra.courses.drafts().then(rows => rows.length === 1 && rows[0].completed === 0)"));
    await app.shot('13b-outline-review');
    await app.clickText('.cw-outline .g-primary', 'Approve outline and write course');
    const written = await app.until("document.querySelector('.ch-title')?.textContent === 'Synthetic course'", 60000);
    check('the written course opens on its own page', written);
    check('…with each unit checked and kept', await js("document.querySelectorAll('.ch-unit').length === 2 && document.querySelectorAll('.ch-item').length === 4"));
    check('…credited to the model that wrote it', /Written with synthetic-demo/.test(await text('.ch-facts') || ''));
    await app.shot('14-written-course');
    check('a written course arrives as a draft to review', await js("!!document.querySelector('.ch-draft') && !document.querySelector('.ch-actions .g-secondary')"));
    await app.clickText('.ch-draft .g-primary', 'Review and approve');
    check('the review shows every step with its keys', await app.until("document.querySelectorAll('.ci-row').length >= 8 && document.querySelectorAll('.ci-choices .is-key, .ci-key').length >= 4", 5000));
    check('compact generation uses readings and numeric quizzes', await js("document.querySelectorAll('.ci-key').length >= 4 && document.querySelectorAll('.ci-figure').length === 0"));
    await app.shot('15-review');
    await js("document.querySelector('.ci-row.is-read .ci-cut').click(), true");
    check('a cut is marked, not yet saved', await js("document.querySelector('.ci-row.is-read').classList.contains('is-cut') && document.querySelector('.ci .cl-count').textContent === '1 cut not saved'"));
    await app.clickText('.ci .cl-go', 'Save and approve');
    check('approving closes the review and the draft banner goes', await app.until("document.querySelector('.ci').hidden && !document.querySelector('.ch-draft')", 5000));
    check('…the cut reading is gone from the first lesson', await js(`window.integra.courses.list().then((l) => window.integra.courses.full(l.find((c) => c.title === 'Synthetic course').id)).then((c) => c.units[0].items[0].steps.length === 3)`));
    await app.clickText('.ch-actions .g-secondary', 'Share as a file');
    await delay(800);
    const files = await fsp.readdir(saves);
    check('an approved course is shared as a file with no one’s progress in it', files.some((f) => f === 'Synthetic course.integracourse')
      && !/"lessons"|"checks"/.test(await fsp.readFile(path.join(saves, 'Synthetic course.integracourse'), 'utf8')), files.join(', '));

    await js("document.querySelector('.ch-go').click(), true");
    await app.until("!!document.querySelector('.cl:not([hidden]) .cl-title')");
    check('the compact lesson opens as ordinary offline reading', await app.until("!!document.querySelector('.cl:not([hidden]) .cl-prose')"));
    const errors = app.errors();
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.stack.split('\n').slice(0, 3).join(' '));
  } finally {
    app?.page?.close(); app?.main?.close();
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-courses-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
