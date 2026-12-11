'use strict';
// Real copied Electron binary; no installed application or system Keychain is modified.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { hardenElectron } = require('./harden-electron');
async function main() {
  const root = path.resolve(__dirname, '..'), scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-fuses-'));
  try {
    const bundle = path.join(scratch, 'Electron.app');
    execFileSync('/usr/bin/ditto', [path.join(root, 'node_modules/electron/dist/Electron.app'), bundle]);
    await hardenElectron(bundle, { resetSignature: true });
    const vault = path.join(scratch, 'vault'); fs.mkdirSync(vault); fs.writeFileSync(path.join(vault, 'note.md'), '# Fixture\n');
    const poison = path.join(scratch, 'poison.js'), marker = path.join(scratch, 'injected');
    fs.writeFileSync(poison, `require('fs').writeFileSync(${JSON.stringify(marker)},'INJECTION');`);
    const result = spawnSync(path.join(bundle, 'Contents/MacOS/Electron'), [root,
      '--shot', path.join(scratch, 'shot.png'), '--vault', vault, '--open', 'note.md',
      '--use-mock-keychain', '--user-data-dir=' + path.join(scratch, 'profile'), '--inspect=0'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require ' + poison }, encoding: 'utf8', timeout: 45000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /probe /);
    assert.equal(fs.existsSync(marker), false, 'NODE_OPTIONS code executed');
    assert.equal(/Debugger listening/.test(result.stderr), false, 'Node inspector opened');
    assert.equal(/\[renderer:(error|warning)\]/.test(result.stdout + result.stderr), false);
    console.log('Release fuse smoke passed: Node mode, environment injection and Node inspection refused; editor mounts.');
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
