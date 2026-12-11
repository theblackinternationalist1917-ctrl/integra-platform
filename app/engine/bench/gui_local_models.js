#!/usr/bin/env node
'use strict';
/*
 * Local models in Integra GUI, end to end over CDP: Settings → AI → Local models, plug and play.
 *
 *   node bench/gui_local_models.js [--label <name>] [--installed]
 *
 * A throwaway profile holds Qwen 3.5 2B with its last megabyte missing (copied from the model the
 * benches already downloaded), so the real download path runs (Hugging Face, a range request, the
 * pinned SHA-256) without fetching 1.3 GB again. Checks: the section lists the models with this
 * Mac's memory; resuming the download finishes, checks out, and puts the model to use, saved, with no
 * step in the Provider menu; the assistant answers from the note with it (llama.cpp, started on demand);
 * Remove, confirmed, deletes it and returns to the provider used before. --installed runs the engine
 * inside ~/Applications/Integra.app, so the llama.cpp bundled and signed with it is the one tested.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launch, delay } = require('./gui_cdp');

const HARNESS = path.resolve(__dirname, '..');
const LABEL = (() => { const i = process.argv.indexOf('--label'); return i > 0 ? process.argv[i + 1] : 'live'; })();
const OUT = path.join(HARNESS, 'bench', 'results', `gui-local-models-${LABEL}`);
const INSTALLED = process.argv.includes('--installed')
  && path.join(os.homedir(), 'Applications/Integra.app/Contents/Resources/engine/integra-engine');
const SOURCE = path.join(os.homedir(), 'Library/Application Support/Integra/verifier/models/Qwen3.5-2B-Q4_K_M.gguf');

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

(async () => {
  if (!fs.existsSync(SOURCE)) { console.error(`Needs ${SOURCE}`); process.exit(2); }
  await fsp.mkdir(OUT, { recursive: true });
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-local-models-'));
  const [vault, profile] = [path.join(scratch, 'vault'), path.join(scratch, 'profile')];
  await fsp.mkdir(vault); await fsp.mkdir(path.join(profile, 'models'), { recursive: true });
  await fsp.writeFile(path.join(vault, 'Welcome.md'), '# Welcome\n\nThe bakery opens at 7 every morning except Sunday.\n');
  const before = { provider: 'openai-compatible', base_url: 'https://api.deepseek.com', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash', verifier: 'rules' };
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [vault], prefs: { assistant: before } }));
  // All but the last megabyte: the button resumes, and fetches only that from Hugging Face.
  const size = fs.statSync(SOURCE).size;
  const part = path.join(profile, 'models', 'Qwen3.5-2B-Q4_K_M.gguf.part');
  execFileSync('/bin/dd', [`if=${SOURCE}`, `of=${part}`, 'bs=1048576', `count=${Math.floor(size / 1048576) - 1}`], { stdio: 'ignore' });
  const engine = path.join(scratch, 'engine.sh');
  await fsp.writeFile(engine, INSTALLED ? `#!/bin/sh\nexec "${INSTALLED}" "$@"\n`
    : `#!/bin/sh\nexec "${HARNESS}/.venv/bin/python" "${HARNESS}/runtime.py" "$@"\n`, { mode: 0o755 });
  const keychain = path.join(scratch, 'local.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'l', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'l', keychain]);
  const prefs = () => JSON.parse(fs.readFileSync(path.join(profile, 'state.json'), 'utf8')).prefs.assistant;
  let app;
  try {
    // The real engine, not the synthetic one: the answer must come from the local model.
    // Dialogs are answered "yes": going back to the cloud provider asks to confirm its endpoint.
    app = await launch('local', { vault, profile, engine, keychain, out: OUT, env: { DEEPSEEK_API_KEY: '' }, demo: false, response: 1 });
    const { js } = app.page;
    const openAi = async () => {
      await js("document.querySelector('.settings-dialog')?.close(); document.getElementById('settings').click(); true");
      await app.until("!!document.querySelector('.settings-menu [data-section=\"ai\"]')");
      await js("document.querySelector('.settings-menu [data-section=\"ai\"]').click()");
      await app.until("document.querySelectorAll('.local-model').length > 0", 15000);
    };
    const row = (name) => `[...document.querySelectorAll('.local-model')].find((r) => r.querySelector('strong').textContent === ${JSON.stringify(name)})`;
    await openAi();
    const listed = await js("[...document.querySelectorAll('.local-model strong')].map((s) => s.textContent)");
    const machine = await js("document.querySelector('.local-machine').textContent");
    check('Settings → AI lists local models, with this Mac’s memory and disk', listed.length >= 5 && /GB of memory/.test(machine), `${listed.join(', ')} | ${machine}`);
    await js(`${row('Qwen 3.5 2B')}.scrollIntoView({ block: 'center' })`);
    await app.shot('01-local-models');
    const resume = await js(`${row('Qwen 3.5 2B')}.querySelector('.local-actions button').textContent`);
    check('a partial download offers to resume', /^Resume download/.test(resume), resume);
    await js(`${row('Qwen 3.5 2B')}.querySelector('.local-actions button').click()`);
    const done = await app.until(`(${row('Qwen 3.5 2B')}?.querySelector('.local-status')?.textContent || '') === 'Downloaded, and now in use.'`, 180000);
    const said = await js(`${row('Qwen 3.5 2B')}.querySelector('.local-status').textContent`);
    check('the download finishes, checks out, and is put to use at once', done, said);
    const saved = prefs();
    check('it is saved as the provider, with no step in the Provider menu', saved.provider === 'local' && saved.model === 'qwen3.5-2b', `${saved.provider} / ${saved.model}`);
    check('the file is the pinned one', fs.existsSync(path.join(profile, 'models', 'Qwen3.5-2B-Q4_K_M.gguf')) && !fs.existsSync(part));
    await app.shot('02-in-use');
    await js("document.querySelector('.settings-dialog')?.close(); true");

    // The assistant, on the local model: the engine starts llama.cpp for it.
    const t = Date.now();
    await js("window.integra.assistant.turn('When does the bakery open? Answer from my notes.', { path: 'Welcome.md' }); true");
    const answered = await app.until("[...document.querySelectorAll('.msg[data-from=\"assistant\"]')].some((m) => /7/.test(m.textContent) && !/Synthetic/.test(m.textContent))", 240000);
    const answer = await js("[...document.querySelectorAll('.msg[data-from=\"assistant\"]')].map((m) => m.textContent).join(' | ').slice(0, 200)");
    check('the assistant answers from the note with the local model', answered, `${Math.round((Date.now() - t) / 1000)} s: ${answer}`);
    await app.shot('03-answer');

    // Remove: a second click confirms; it goes back to the provider used before.
    await openAi();
    await js(`${row('Qwen 3.5 2B')}.scrollIntoView({ block: 'center' })`);
    const removeButton = `[...${row('Qwen 3.5 2B')}.querySelectorAll('button')].find((b) => /remove/i.test(b.textContent))`;
    await js(`${removeButton}.click()`);
    const confirmText = await js(`${removeButton}.textContent`);
    check('Remove asks once more, naming the space it frees', /Click again to remove \(frees 1\.3 GB\)/.test(confirmText), confirmText);
    await js(`${removeButton}.click()`);
    await app.until(`(${row('Qwen 3.5 2B')}?.querySelector('.local-actions button')?.textContent || '').startsWith('Download')`, 15000);
    const after = prefs();
    const asked = (await app.dialogs()).find((d) => d.kind === 'confirm');
    check('going back to the cloud provider asks first, naming where requests will go', /api\.deepseek\.com/.test(asked?.message || ''), asked?.message);
    check('removing the model in use deletes it and returns to the provider used before', !fs.existsSync(path.join(profile, 'models', 'Qwen3.5-2B-Q4_K_M.gguf'))
      && after.provider === 'openai-compatible' && after.base_url === before.base_url && after.model === before.model, `${after.provider} / ${after.model}`);
    const errors = app.errors();
    check('no renderer errors or warnings', !errors.length, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('run completed', false, e.message);
  } finally {
    app?.page?.close(); app?.main?.close();
    try { process.kill(-app.child.pid); } catch { /* gone */ }
    await delay(5000);                                  // the watcher checks every 2 s
    const left = execFileSync('/bin/sh', ['-c', 'pgrep -f "llama-server.*integra-local-models" || true']).toString().trim();
    check('no model server is left running after Integra quits', !left, left);
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    const failed = results.filter((r) => !r.ok).length;
    await fsp.writeFile(path.join(HARNESS, 'bench', 'results', `gui-local-models-${LABEL}.jsonl`), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${path.relative(HARNESS, OUT)}`);
    process.exit(failed ? 1 : 0);
  }
})();
