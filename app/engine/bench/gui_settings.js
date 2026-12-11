#!/usr/bin/env node
'use strict';
/*
 * Settings in Integra GUI, over CDP: the six sections, and each page doing what it says.
 *
 *   node bench/gui_settings.js [--label <name>]
 *
 * Vaults lists the remembered vaults and offers open, create and join; Editor's switches reach the
 * open editor at once; Appearance holds only the look; Keyboard shortcuts narrows as you type and
 * says which action lost a key it gave away; Updates lists what Integra is built on.
 * Screenshots go to bench/results/gui-settings-<label>/. A throwaway keychain, never the login one.
 */
const { execFileSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : new Date().toISOString().slice(0, 10); })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-settings-${LABEL}`);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-settings-'));
  const vault = path.join(scratch, 'Team notes'), other = path.join(scratch, 'Reading group'), profile = path.join(scratch, 'profile');
  for (const dir of [vault, other, profile]) await fsp.mkdir(dir);
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nOne line.\n');
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault, other] }));
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'settings.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'a', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'a', keychain]);
  let app;
  try {
    app = await launch('settings', { vault, profile, engine, keychain, out: OUT });
    const { js } = app.page;
    const rows = () => js("[...document.querySelectorAll('.settings-dialog .setting-row')].map((r) => r.querySelector('.setting-text > span')?.textContent)");
    const open = async (section) => {
      if (!await js("!!document.querySelector('.settings-dialog[open]')")) await js("document.getElementById('settings').click()");
      if (!await js("!!document.querySelector('.settings-menu')")) await js("document.querySelector('.settings-dialog [aria-label=\"Back to Settings\"]').click()");
      await app.until("!!document.querySelector('.settings-menu')");
      await js(`document.querySelector('.settings-menu [data-section="${section}"]').click()`);
      return app.until("!document.querySelector('.settings-menu') && document.querySelector('.settings-scroll').children.length > 0");
    };

    await js("document.getElementById('settings').click()");
    await app.until("!!document.querySelector('.settings-menu')");
    const sections = await js("[...document.querySelectorAll('.settings-menu button')].map((b) => b.dataset.section)");
    check('six sections, General split into its parts', ['vaults', 'ai', 'editor', 'appearance', 'shortcuts'].every((s, i) => sections[i] === s), sections.join(', '));
    await app.shot('menu');

    await open('vaults');
    const vaults = await js("[...document.querySelectorAll('.vault-choice strong')].map((s) => s.textContent)");
    const actions = await js("[...document.querySelectorAll('.settings-dialog .setting-actions button')].map((b) => b.textContent)");
    check('Vaults lists the remembered vaults, the open one marked', vaults.includes('Team notes') && vaults.includes('Reading group')
      && await js("document.querySelector('.vault-choice:disabled strong')?.textContent === 'Team notes'"), vaults.join(', '));
    check('Vaults opens, creates and joins in one row', actions.join('|') === 'Open folder…|New shared vault…|Join shared vault…', actions.join(', '));
    check('shared vaults: your name and opening at login', (await rows()).join('|') === 'Your name|Open at login');
    await app.shot('vaults');

    await open('editor');
    check('Editor: the mode and four switches', (await rows()).join('|') === 'Editing mode|Readable line length|Line numbers|Spellcheck|Vim keys');
    await js("[...document.querySelectorAll('.settings-dialog .setting-row')].find((r) => r.textContent.startsWith('Line numbers')).querySelector('input.switch').click()");
    check('a switch reaches the open editor at once', await app.until("!!document.querySelector('.cm-lineNumbers')"));
    check('and is saved', await app.until("integra.prefs.get().then((p) => p.editor?.lineNumbers === true)"));
    await app.shot('editor');

    await open('appearance');
    const look = await rows();
    check('Appearance holds the look alone', look.join('|') === 'Logo|Assistant replies|Interface|Writing|Code' && await js("document.querySelectorAll('.theme-choice').length === 2"), look.join(', '));
    await app.shot('appearance');

    await open('shortcuts');
    await js("(() => { const f = document.querySelector('.key-find'); f.value = 'zoom'; f.dispatchEvent(new Event('input')); })()");
    check('the find field narrows the shortcuts', (await rows()).join('|') === 'Zoom in|Zoom out');
    await js("(() => { const f = document.querySelector('.key-find'); f.value = ''; f.dispatchEvent(new Event('input')); })()");
    await js("[...document.querySelectorAll('.settings-dialog .setting-row')].find((r) => r.textContent.startsWith('New note')).querySelector('.key-combo').click()");
    await app.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'o', code: 'KeyO', modifiers: 4, windowsVirtualKeyCode: 79 });
    await app.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', modifiers: 4, windowsVirtualKeyCode: 79 });
    const moved = await app.until("integra.prefs.get().then((p) => p.keybindings?.newNote === 'ctrl+o' && !p.keybindings?.quickOpen)");
    const said = await js("document.querySelector('.keys-settings .setting-note').textContent");
    check('a key given to another action is taken, and the page says from which', moved && /Quick open/.test(said), said);
    await app.shot('shortcuts');
    await app.clickText('.settings-dialog button', 'Reset to defaults');
    check('reset puts every key back', await app.until("integra.prefs.get().then((p) => p.keybindings?.quickOpen === 'ctrl+o' && p.keybindings?.newNote === 'shift+n')"));

    if (sections.includes('updates')) {
      await open('updates');
      check('Updates lists what Integra is built on', await app.until("document.querySelectorAll('.updates .update-version').length === 6"));
      await app.shot('updates');
    } else check('Updates is left out where this build cannot update', !await js('!!integra.updates'));

    check('no renderer errors', app.errors().length === 0, app.errors().slice(0, 2).join(' | '));
  } catch (error) {
    check('settings bench completes', false, error.message);
    if (app) await app.shot('failure').catch(() => {});
  } finally {
    if (app) { try { process.kill(-app.child.pid, 'SIGTERM'); } catch { /* gone */ } await delay(500); }
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* removed with the folder */ }
    await fsp.rm(scratch, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}`);
    process.exit(failed ? 1 : 0);
  }
})();
