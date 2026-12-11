#!/usr/bin/env node
'use strict';
// Exercise the same preview launcher used by UI work, on a disposable vault and profile.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-startup-'));
  const vault = path.join(scratch, 'vault'), profile = path.join(scratch, 'profile');
  await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nStartup fixture.\n');
  try {
    // Leave Goals open before quitting, then reuse the same saved profile.
    for (const phase of ['default', 'restart', 'goals']) {
      const app = await launch(`startup-${phase}`, {
        vault, profile, engine: '', keychain: '',
        env: { INTEGRA_ENGINE: '', INTEGRA_KEYCHAIN: '' },
        ...(phase === 'goals' ? { openGoals: true } : {}),
      });
      try {
        const state = await app.page.js(`(() => {
          const goals = document.querySelector('section.goals');
          return { hidden: goals.hidden, display: getComputedStyle(goals).display,
            open: document.querySelector('.center').classList.contains('is-goals'),
            editor: Boolean(document.querySelector('.cm-content')) };
        })()`);
        assert.equal(state.editor, true, `${phase}: editor mounted`);
        assert.equal(state.hidden, phase !== 'goals', `${phase}: Goals visibility`);
        assert.equal(state.open, phase === 'goals', `${phase}: Goals mode`);
        if (phase !== 'goals') assert.equal(state.display, 'none');
        if (phase === 'default') {
          await app.page.js("document.getElementById('toggle-goals').click(); true");
          assert(await app.until("!document.querySelector('section.goals').hidden"), 'Goals still opens on request');
        }
        assert.deepEqual(app.errors(), [], `${phase}: renderer errors`);
        console.log(`PASS ${phase}: ${JSON.stringify(state)}`);
      } finally {
        app.page.close(); app.main.close();
        const exited = new Promise(resolve => app.child.once('exit', resolve));
        process.kill(-app.child.pid, 'SIGTERM');
        await Promise.race([exited, delay(5000)]);
        if (app.child.exitCode === null && app.child.signalCode === null) {
          process.kill(-app.child.pid, 'SIGKILL');
          await exited;
        }
      }
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
