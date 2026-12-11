'use strict';
// Run the synthetic paired bench with the same host-bound provider credential as Integra.
// Only the selected provider value enters the child environment; it is never printed or saved.
const path = require('node:path'), os = require('node:os');
const { spawn } = require('node:child_process');
const GUI = '/Users/anonymous/Documents/Integra GUI';
const { app } = require('electron');
const { createCredentialStore } = require(path.join(GUI, 'src/main/localCredentials'));
const { osCredentialProtection } = require(path.join(GUI, 'src/main/credentialProtection'));
app.setName('Integra');
(async () => {
  await app.whenReady();
  const store = createCredentialStore(path.join(os.homedir(), 'Library/Application Support/Integra/credentials.json'),
    osCredentialProtection({ storage: () => require('electron').safeStorage, ready: () => app.whenReady() }));
  const env = await store.environment({ key_env: 'DEEPSEEK_API_KEY', base_url: 'https://api.deepseek.com/v1' });
  if (!env.DEEPSEEK_API_KEY) throw new Error('The saved DeepSeek credential is unavailable');
  const root = path.resolve(__dirname, '..');
  const child = spawn(path.join(root, '.venv/bin/python'), [path.join(__dirname, 'paired_eval.py'), ...process.argv.slice(2)], {
    cwd: root, env: { ...process.env, DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY }, stdio: 'inherit' });
  child.on('error', e => { console.error(e.message); app.exit(1); });
  child.on('exit', code => app.exit(code || 0));
})().catch(e => { console.error(e.message); app.exit(1); });
