'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { ServicePermissions, setAdmin, setReadOnly, setLocked, clearAdministrators, permissionStatus } = require('../src/main/collab/servicePermissions');

async function scope(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-scope-permissions-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const service = { open: new Map(), paused: new Map(), notices: new Map() };
  const authority = new ServicePermissions(service);
  const folder = async name => { const root = path.join(base, name); await fs.mkdir(root, { recursive: true }); return root; };
  const marker = async root => { await fs.mkdir(path.join(root, '.integra')); await fs.writeFile(path.join(root, '.integra/shared.json'), '{}'); };
  return { base, service, authority, folder, marker };
}

test('startup, paused registrations and scope aliases cannot bypass synchronous permission checks', async t => {
  const r = await scope(t), root = await r.folder('Shared'), personal = await r.folder('Personal');
  assert.equal(r.authority.permission(personal, 'Note.md').allowed, false);
  const stat = await fs.stat(root); r.authority.load({ vault: { root, dev: stat.dev, ino: stat.ino } });
  assert.equal(r.authority.permission(personal, 'Note.md').allowed, true);
  assert.equal(r.authority.permission(root, 'Note.md').allowed, false);
  const calls = [], permissions = { hash: 'policy', isAdmin: () => false, isCreator: false };
  r.service.open.set('vault', { shared: { permissions, permission: (rel, options) => {
    calls.push([rel, options]); return { shared: true, allowed: rel !== 'Read-only.md', policyHash: 'policy' };
  } } });
  assert.equal(r.authority.permission(root, 'Read-only.md').allowed, false);
  assert.equal(r.authority.permission(root, 'Writable.md').allowed, true);
  const alias = path.join(r.base, 'Alias'); await fs.symlink(root, alias);
  assert.equal(r.authority.permission(alias, 'Read-only.md').allowed, false);
  assert.deepEqual(calls.at(-1), ['Read-only.md', {}]);
  r.service.paused.set('vault', 'network startup failed');
  assert.equal(r.authority.permission(root, 'Writable.md').allowed, false);
});

test('ancestor directory operations protect shared descendants while unrelated files remain writable', async t => {
  const r = await scope(t), root = await r.folder('Shared'), sibling = await r.folder('Shared-extra');
  r.authority.load({ vault: { root } });
  assert.equal(r.authority.permission(r.base, '', { tree: true, metadata: true }).allowed, false);
  assert.equal(r.authority.permission(r.base, 'Outside.md').allowed, true);
  assert.equal(r.authority.permission(sibling, 'Note.md').allowed, true);
  assert.equal(r.authority.permission(r.base, '../Escape.md').allowed, false);
});

test('unregistered moved markers and nested markers fail closed without following descendant symlinks', async t => {
  const r = await scope(t), moved = await r.folder('Moved'), personal = await r.folder('Personal');
  await r.marker(moved); r.authority.load({});
  assert.equal(r.authority.permission(moved, 'Note.md').allowed, false);
  assert.equal(r.authority.permission(r.base, '', { tree: true }).allowed, false);
  await fs.symlink(moved, path.join(personal, 'Alias'));
  assert.equal(r.authority.permission(personal, '', { tree: true }).allowed, true);
  assert.equal(r.authority.permission(personal, 'Alias/Note.md').allowed, false);
});

test('creator designation, administrator protection and removal use separate authority', async () => {
  const creator = 'aa'.repeat(32), bob = 'bb'.repeat(32), noteId = 'cd'.repeat(16), imageId = 'ef'.repeat(16);
  const p = { ready: true, busy: false, hash: 'current', isCreator: true, locked: false, roles: { admins: [] }, readOnly: new Set() };
  p.isAdmin = device => device ? device === creator || p.roles.admins.includes(device) : p.isCreator || p.roles.admins.includes(bob);
  const layout = new Map([[noteId, 'Note.md'], [imageId, 'Image.png']]), changes = [];
  const shared = { permissions: p, members: () => [{ device: creator, creator: true }, { device: bob, creator: false }],
    docs: { layout: () => layout, byPath: () => new Map([...layout].map(([id, name]) => [name.toLowerCase(), id])) },
    bridge: { layout: () => layout }, changePermissions: async patch => {
      changes.push(patch); if (patch.admins) p.roles.admins = patch.admins;
      if (patch.readOnly) p.readOnly = new Set(patch.readOnly); if (patch.locked !== undefined) p.locked = patch.locked;
    } };
  const service = Object.assign(new EventEmitter(), { open: new Map([['vault', { shared }]]), paused: new Map(), notices: new Map(), status: async () => permissionStatus({ shared }) });
  await setAdmin(service, 'vault', bob, true); assert.deepEqual(p.roles.admins, [bob]);
  p.isCreator = false;
  await assert.rejects(setAdmin(service, 'vault', bob, false), /Only the creator/);
  await setReadOnly(service, 'vault', 'Note.md', true); assert.ok(p.readOnly.has(noteId));
  await setLocked(service, 'vault', true); assert.equal(p.locked, true);
  assert.deepEqual(permissionStatus({ shared }).permissions, [{ docId: noteId, path: 'Note.md', readOnly: true }, { docId: imageId, path: 'Image.png', readOnly: false }]);
  p.isCreator = true; await clearAdministrators(service, 'vault', [bob]); assert.deepEqual(p.roles.admins, []);
  assert.deepEqual(changes.at(-1), { admins: [] });
  p.ready = false; await assert.rejects(setLocked(service, 'vault', false), /verified/);
});
