'use strict';
// Run the A/B test using the GUI's normal, endpoint-bound credential API. Secrets travel
// only in the child's environment, never arguments, output, or result files.
const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
app.setName('Integra');
const userData = path.join(app.getPath('appData'), 'Integra');
app.setPath('userData', userData);
app.whenReady().then(async () => {
  const gui = path.join(app.getPath('home'), 'Applications/Integra.app/Contents/Resources/app/src/main');
  const { createCredentialStore } = require(path.join(gui, 'localCredentials.js'));
  const { osCredentialProtection } = require(path.join(gui, 'credentialProtection.js'));
  const settings = JSON.parse(await fs.readFile(path.join(userData, 'state.json'), 'utf8')).prefs.assistant;
  const store = createCredentialStore(path.join(userData, 'credentials.json'), osCredentialProtection());
  const credentialEnv = await store.environment({ ...settings, verifier: 'rules' });
  if (!credentialEnv[settings.key_env]) throw new Error('Configured reasoning credential unavailable');
  const ripgrep = path.resolve(gui, '../../../ripgrep/rg');
  await fs.access(ripgrep, 1);
  const extra = ['--provider', settings.provider, '--base-url', settings.base_url,
    '--model', settings.model, '--key-env', settings.key_env];
  const child = spawn(path.join(root, '.venv/bin/python'),
    [path.join(__dirname, 'context_ab.py'), ...process.argv.slice(2), ...extra],
    { cwd: root, env: { ...process.env, ...credentialEnv, INTEGRA_RG: ripgrep }, stdio: 'inherit' });
  child.on('exit', code => app.exit(code ?? 1));
  child.on('error', () => { console.error('Could not start benchmark process'); app.exit(1); });
}).catch(error => {
  console.error('Benchmark credential loading failed:', error.message);
  app.exit(1);
});
