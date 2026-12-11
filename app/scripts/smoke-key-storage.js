#!/usr/bin/env node
'use strict';
/* A fresh Electron process must reopen the same encrypted creator identity. Mock Keychain
 * keeps this test away from the person's login Keychain; encryption is Electron's native API. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createSecretStore } = require('../src/main/collab/secrets');
const { osCredentialProtection } = require('../src/main/credentialProtection');
const keys = require('../src/main/collab/keys');

async function native() {
  const { app, safeStorage } = require('electron');
  const [phase, directory] = process.argv.slice(2);
  await app.whenReady();
  const file = path.join(directory, 'secrets.json'), identity = path.join(directory, 'identity.json');
  if (phase === 'create') {
    const store = createSecretStore(file, osCredentialProtection());
    const device = await store.device(), admin = keys.newSigningPair();
    const id = keys.vaultIdFor(admin.publicKey);
    await store.setVault(id, { key: keys.newVaultKey(), epoch: 0, adminSecretKey: admin.secretKey });
    await fs.writeFile(identity, JSON.stringify({ id, device: device.publicKey.toString('hex'), admin: admin.publicKey.toString('hex') }));
  } else {
    const expected = JSON.parse(await fs.readFile(identity, 'utf8'));
    const before = await fs.readFile(file);
    if (phase === 'recover') {
      // Electron retains an unavailable async provider for the process; repeated calls fail.
      safeStorage.decryptStringAsync = async () => { throw new Error('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.'); };
    }
    const store = createSecretStore(file, osCredentialProtection());
    const device = await store.device(), vault = await store.vault(expected.id);
    assert.equal(device.publicKey.toString('hex'), expected.device);
    const message = Buffer.from('creator survived restart');
    assert.ok(keys.verify(keys.sign(message, vault.adminSecretKey), message, Buffer.from(expected.admin, 'hex')));
    assert.deepEqual(await fs.readFile(file), before, 'no key was replaced or rewritten');
  }
  console.log(`ok  ${phase}: native encrypted identity`);
  app.quit();
}

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-key-smoke-'));
  try {
    // `recover` exercises macOS's synchronous Keychain fallback; Windows (DPAPI) has no such path.
    for (const phase of process.platform === 'darwin' ? ['create', 'reopen', 'recover'] : ['create', 'reopen']) {
      await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [__filename, phase, scratch, '--use-mock-keychain', `--user-data-dir=${path.join(scratch, 'profile')}`], { stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        child.stdout.on('data', data => { output += data; });
        child.stderr.on('data', data => { output += data; });
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${phase} timed out: ${output}`)); }, 20000);
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', code => {
          clearTimeout(timer);
          if (code !== 0) reject(new Error(`${phase} failed (${code}): ${output}`));
          else { process.stdout.write(output); resolve(); }
        });
      });
    }
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }
}

if (process.versions.electron) native().catch(error => { console.error(error); require('electron').app.exit(1); });
else main().catch(error => { console.error(error); process.exitCode = 1; });
