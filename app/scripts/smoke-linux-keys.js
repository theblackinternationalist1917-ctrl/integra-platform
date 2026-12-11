#!/usr/bin/env node
'use strict';
// Run under a disposable dbus-run-session. Lock its GNOME collection before the locked phase.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createSecretStore } = require('../src/main/collab/secrets');
const { osCredentialProtection } = require('../src/main/credentialProtection');

async function native() {
  const { app, safeStorage } = require('electron');
  const [phase, directory] = process.argv.slice(2);
  await app.whenReady();
  const file = path.join(directory, 'secrets.json'), identity = path.join(directory, 'identity.json');
  const store = createSecretStore(file, osCredentialProtection());
  if (phase === 'create') {
    const device = await store.device(); await fs.writeFile(identity, device.publicKey.toString('hex'));
  } else if (phase === 'reopen') {
    assert.equal((await store.device()).publicKey.toString('hex'), await fs.readFile(identity, 'utf8'));
  } else {
    const before = await fs.readFile(file);
    assert.ok(['locked', 'basic', 'unavailable'].includes(phase));
    await assert.rejects(store.device(), /Secure credential storage/);
    assert.deepEqual(await fs.readFile(file), before);
  }
  console.log('ok Linux credentials:', phase, safeStorage.getSelectedStorageBackend()); app.quit();
}
native().catch(error => { console.error(error); require('electron').app.exit(1); });
