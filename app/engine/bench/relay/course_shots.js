#!/usr/bin/env node
'use strict';
/*
 * A course file as it looks in Integra: imported into a throwaway profile, its page, then each
 * figure as the review shows it. node bench/relay/course_shots.js <course.json> <out-dir> [--dark]
 */
const { execFileSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('../gui_cdp');
const HARNESS = path.resolve(__dirname, '..', '..');

(async () => {
  const [file, out] = [path.resolve(process.argv[2]), path.resolve(process.argv[3])];
  await fsp.mkdir(out, { recursive: true });
  const s = await fsp.mkdtemp(path.join(os.tmpdir(), 'course-shots-'));
  const vault = path.join(s, 'v'), profile = path.join(s, 'p');
  for (const d of [vault, profile]) await fsp.mkdir(d);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: { provider: 'openai-compatible', base_url: 'http://localhost:9/v1', key_env: 'D', model: 'synthetic-demo', verifier: 'rules' } } }));
  const engine = path.join(s, 'e.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const kc = path.join(s, 'k.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'k', kc]);
  const app = await launch('shots', { openGoals: true, vault, profile, engine, keychain: kc, out, answers: { open: file } });
  const { js, send } = app.page;
  try {
    await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 900, deviceScaleFactor: 2, mobile: false });
    // The note beside Goals is closed, so the course has the whole centre.
    await js("document.querySelector('.goals-split-close')?.click(), true");
    if (process.argv.includes('--dark')) await js("document.documentElement.dataset.palette = 'dark', true");
    await app.until("!!document.querySelector('.cs .gh-new')");
    await app.clickText('.cs .gh-new', 'Open a course file');
    await app.until("!!document.querySelector('.ch-title')", 8000);
    await app.shot('00-course-page');
    await app.clickText('.ch-draft .g-primary', 'Review');
    await app.until("document.querySelectorAll('.ci-row').length > 0", 5000);
    const count = await js("document.querySelectorAll('.ci-figure').length");
    for (let i = 0; i < count; i++) {
      const box = await js(`(() => { const f = document.querySelectorAll('.ci-figure')[${i}]; f.scrollIntoView({ block: 'center' }); const r = f.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      await delay(500);
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 } });
      await fsp.writeFile(path.join(out, `fig-${String(i + 1).padStart(2, '0')}.png`), Buffer.from(data, 'base64'));
    }
    console.log(`${count} figures · errors: ${app.errors().length ? app.errors().slice(0, 3).join(' | ') : 'none'}`);
  } finally { app.page.close(); app.main.close(); try { process.kill(-app.child.pid); } catch { /* gone */ } execFileSync('/usr/bin/security', ['delete-keychain', kc]); }
})();
