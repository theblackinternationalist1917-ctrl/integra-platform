'use strict';
/* Which vaults count as shared for full access (scope.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sharedScope } = require('../src/main/collab/scope');

const registry = (...roots) => ({ read: async () => ({ vaults: Object.fromEntries(roots.map((root, i) => [String(i), { root }])) }) });

test('a deleted shared vault left in the registry does not make every local vault shared', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'scope-'));
  const local = path.join(home, 'Local'); await fs.mkdir(local);
  assert.equal(await sharedScope(local, registry(path.join(home, 'Gone'))), false);
  // ...but its old path still counts if the open vault sits where it was, or around it.
  assert.equal(await sharedScope(local, registry(path.join(local, 'Gone'))), true);
  assert.equal(await sharedScope(local, registry(local)), true);
});

test('a shared folder anywhere inside or above the vault counts, registered or not', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'scope-'));
  const local = path.join(home, 'Local'), nested = path.join(local, 'a', '.integra');
  await fs.mkdir(nested, { recursive: true });
  assert.equal(await sharedScope(local, registry()), false);
  await fs.writeFile(path.join(nested, 'shared.json'), '{}');
  assert.equal(await sharedScope(local, registry()), true);
  assert.equal(await sharedScope(path.join(local, 'a', 'b'), registry()), true);
});

test('an unreadable registry never grants full access', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'scope-'));
  assert.equal(await sharedScope(home, { read: async () => { throw new Error('locked'); } }), true);
});
