'use strict';
/*
 * An area's files in an encrypted vault (collab/areaAtRest.js): sealed under the area's key; when this device stops being
 * a reader the key is let go and the files stay, unreadable; given back, they read again. Nothing is deleted.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Y = require('yjs');
const keys = require('../src/main/collab/keys');
const areas = require('../src/main/collab/areas');
const { wireAtRest } = require('../src/main/collab/areaAtRest');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

const hex = (d) => d.publicKey.toString('hex');
const alice = keys.newSigningPair(), bob = keys.newSigningPair();
const T = { bob: 'b0'.repeat(32) };
const members = [{ device: hex(alice), creator: true, ticket: null }, { device: hex(bob), creator: false, ticket: T.bob }];
const isAdmin = (d) => d === hex(alice);

async function setup(read) {
  const index = new Y.Doc();
  const made = areas.saveArea([], { folder: 'Board', name: 'Board', read, write: read }, { ctx: areas.contextOf({ areas: [] }, index, members, isAdmin), members });
  const permissions = { areas: made.areas, isAdmin };
  areas.giveKey(index, made.area, made.key, { device: alice, members, ctx: areas.contextOf(permissions, index, members, isAdmin) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atrest-'));
  const backend = await SealedBackend.create(path.join(dir, 'v'), { deviceId: 'dev-a', unlockKey: random(32), recoveryKey: random(32) });
  const shared = Object.assign(new EventEmitter(), { device: bob, permissions, docs: { index }, roster: { list: () => members, entry: (d) => members.find((m) => m.device === d) }, vault: { sealed: backend } });
  return { shared, backend, index, made, permissions, dir: path.join(dir, 'v') };
}
const bytesOf = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(fs.readFileSync(path.join(d, e.name)).toString('latin1')); }; walk(dir); return out.join(''); };

test('a file in an area is sealed under the area key, one outside under the base key', async () => {
  const { shared, backend, made } = await setup([`person:${T.bob}`]);
  shared.device = alice; // alice made the key and holds it
  wireAtRest(shared);
  await backend.write('Board/Minutes.md', 'secret minutes');
  await backend.write('Open/Plan.md', 'open plan');
  assert.equal(backend.entry('Board/Minutes.md').keyring, `area:${made.area.id}:0`);
  assert.equal(backend.entry('Open/Plan.md').keyring, 'base');
  assert.equal((await backend.read('Board/Minutes.md')).toString(), 'secret minutes');
});

test('losing the reader role drops the key; the file stays, unreadable, and reads again when the key is back', async () => {
  const { shared, backend, made, permissions, dir } = await setup([`person:${T.bob}`]);
  shared.device = alice;
  const wired = wireAtRest(shared);
  await backend.write('Board/Minutes.md', 'secret minutes');
  assert.ok(!bytesOf(dir).includes('secret minutes'));
  const was = shared.permissions;
  shared.permissions = { ...permissions, areas: [] }; // the area is gone from the policy
  wired.sync();
  await assert.rejects(backend.read('Board/Minutes.md'), { code: 'no-key' });
  assert.ok(backend.stat('Board/Minutes.md'), 'still listed, never deleted');
  shared.permissions = was; wired.sync();
  assert.equal((await backend.read('Board/Minutes.md')).toString(), 'secret minutes');
});
