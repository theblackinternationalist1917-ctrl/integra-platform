'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const Y = require('yjs');
const model = require('../src/main/collab/network');
const { room, connect, until } = require('./collabRoom');
const copy = doc => { const next = new Y.Doc(); Y.applyUpdate(next, Y.encodeStateAsUpdate(doc)); return next; };
const profile = { version: 1, name: 'Research network', about: 'Shared research', contributors: [], revision: 0 };
const resource = (author, overrides = {}) => ({ kind: 'core', title: 'Program', body: 'Our durable foundation', url: '', latitude: null, longitude: null, files: [], invite: '', revision: 0, updatedAt: Date.now(), updatedBy: author, ...overrides });

test('network metadata rejects self-appointed contributors, stale edits, path traversal, and lockdown writes', () => {
  const author = 'a'.repeat(64), member = 'b'.repeat(64), id = '1'.repeat(32);
  const before = new Y.Doc(); before.getMap('network').set('profile', profile);
  const attack = copy(before); attack.getMap('network').set('profile', { ...profile, contributors: [member], revision: 1 });
  attack.getMap('network').set(id, resource(member));
  assert.throws(() => model.validateNetwork(before, attack, { author: member }), /administrator/);
  const next = copy(before); next.getMap('network').set(id, resource(author));
  model.validateNetwork(before, next, { author, isAdmin: true });
  assert.throws(() => model.validateNetwork(before, next, { author: member }), /selected contributors/);
  assert.throws(() => model.validateNetwork(before, next, { author, isAdmin: true, locked: true }), /selected contributors/);
  const stale = copy(next); stale.getMap('network').set(id, resource(author, { body: 'stale revision' }));
  assert.throws(() => model.validateNetwork(next, stale, { author, isAdmin: true }), /reload/);
  const bad = copy(before); bad.getMap('network').set(id, resource(author, { files: [{ path: '../escape.md', base64: 'eA==' }] }));
  assert.throws(() => model.validateNetwork(before, bad, { author, isAdmin: true }), /Invalid network resource/);
  assert.equal(model.validFiles([{ path: 'a.md', base64: 'eA==' }, { path: 'A.md', base64: 'eA==' }]), false);
  assert.equal(model.validFiles([{ path: 'a', base64: 'eA==' }, { path: 'a/b.md', base64: 'eA==' }]), false);
  const gone = copy(next); gone.getMap('network').delete('profile');
  assert.throws(() => model.validateNetwork(next, gone, { author, isAdmin: true }), /Invalid network profile/);
  for (const doc of [before, attack, next, stale, bad, gone]) doc.destroy();
});

test('network library syncs, grants contributors, gates existing feature files, and survives policy checkpoints', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('member');
  const device = b.device.publicKey.toString('hex');
  await model.mutate(a, map => map.set('profile', profile));
  const id = await model.saveResource(a, { kind: 'core', title: 'Start here', body: 'Welcome to the network', revision: -1 });
  connect(a, b);
  await until(() => b.permissions.ready && model.profile(b.docs.index)?.name === profile.name && b.docs.index.getMap('network').has(id));
  const own = await model.saveResource(b, { kind: 'core', title: 'Member document', revision: -1 });
  await until(() => a.docs.index.getMap('network').has(own));
  assert.equal(a.docs.index.getMap('network').get(own).createdBy, device);
  await assert.rejects(model.saveResource(b, { id, kind: 'core', title: 'Not mine', revision: 0 }), /selected contributors/);
  assert.equal(b.permission('News/Shared sources.md', { create: true }).allowed, false);
  await model.mutate(a, map => map.set('profile', { ...map.get('profile'), contributors: [device], revision: 1 }));
  await until(() => model.profile(b.docs.index)?.contributors.includes(device));
  await model.saveResource(b, { id, kind: 'core', title: 'Start here', body: 'A contributor improved this', revision: 0 });
  await until(() => a.docs.index.getMap('network').get(id)?.revision === 1);
  assert.equal(b.permission('News/Shared sources.md', { create: true }).allowed, true);
  // Reuse the actual Atlas store and feed-set writer against the network hub.
  const { Vault } = require('../src/main/vault');
  const vault = new Vault(); await vault.open(a.root); t.after(() => vault.close());
  vault.writePermission = (rel, opts) => a.permission(rel, opts);
  const { AtlasStore } = require('../src/main/atlas/store');
  const atlas = await new AtlasStore(vault).create('', 'Network atlas');
  const news = require('../src/main/news/newsSets').newsSets({ vault, index: { filesWith: async () => [] } });
  const feeds = await news.create('Network sources');
  await until(async () => (await b.read(`${atlas.path}/atlas.json`)) && (await b.read(feeds.path)));
  assert.equal((await new AtlasStore(vault).list())[0].title, 'Network atlas');
  const chat = require('../src/main/collab/chat');
  chat.writeMessage(b.docs.index, b.id, b.device, { id: '2'.repeat(32), text: 'A member can participate', by: 'Member' });
  await until(() => chat.readChat(a.docs.index, a.id).some(m => m.text === 'A member can participate'));
  await a.changePermissions({ admins: [device] });
  await until(() => b.permissions.ready && b.permissions.isAdmin());
  assert.equal(model.profile(b.docs.index).name, profile.name, 'role checkpoint retains network profile');
  assert.equal(b.docs.index.getMap('network').get(id).body, 'A contributor improved this');
  await a.changePermissions({ admins: [] });
  await until(() => b.permissions.ready && !b.permissions.isAdmin());
  await model.mutate(a, map => map.set('profile', { ...map.get('profile'), contributors: [], revision: 2 }));
  await until(() => model.profile(b.docs.index)?.revision === 2);
  assert.equal(b.permission('News/Shared sources.md').allowed, false);
  await assert.rejects(model.saveResource(b, { id, kind: 'core', title: 'Bad edit', revision: 1 }), /selected contributors/);
  assert.equal(model.state(a).resources[0].invite, undefined, 'invite secrets stay out of renderer snapshots');
});

test('template snapshots preserve binary data and exports never overwrite a folder', async t => {
  const { capture, exportFolder } = require('../src/main/networks/files');
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-files-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source'); await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'Template.docx'), Buffer.from([0, 255, 1, 2, 3]));
  await fs.writeFile(path.join(source, '.private'), 'excluded');
  const captured = await capture(source, true);
  assert.equal(captured.length, 1);
  const destination = path.join(base, 'output'); await exportFolder(destination, captured);
  assert.deepEqual(await fs.readFile(path.join(destination, 'Template.docx')), Buffer.from([0, 255, 1, 2, 3]));
  await assert.rejects(exportFolder(destination, captured), /EEXIST/);
  await fs.symlink(path.join(source, 'Template.docx'), path.join(source, 'link.docx'));
  await assert.rejects(capture(source, true), /symbolic links/);
});

test('Networks window only has its own IPC; launcher can open Networks without any vault', () => {
  const { allowed } = require('../src/main/ipcSecurity');
  const page = name => require('node:url').pathToFileURL(path.join(__dirname, '../src/renderer', name)).href;
  assert.equal(allowed('networks:open', page('launch.html')), true);
  assert.equal(allowed('networks:save', page('networks.html')), true);
  for (const channel of ['vault:read', 'vault:write', 'assistant:mode', 'collab:invite', 'networks:publishFromVault']) assert.equal(allowed(channel, page('networks.html')), false, channel);
  assert.equal(allowed('networks:open', page('print.html')), false);
});

test('ordinary members own new documents, templates and packages without gaining control of other resources', () => {
  const owner = 'a'.repeat(64), member = 'b'.repeat(64), other = 'c'.repeat(64), id = '7'.repeat(32);
  const before = new Y.Doc(); before.getMap('network').set('profile',profile);
  for (const kind of ['core','work','document-template','vault-template','plan','curriculum','atlas','feeds']) {
    const added = copy(before); added.getMap('network').set(id,resource(member,{kind,createdBy:member}));
    model.validateNetwork(before,added,{author:member});
    const edited = copy(added); edited.getMap('network').set(id,resource(member,{kind,createdBy:member,revision:1,body:'Edited by its owner'}));
    model.validateNetwork(added,edited,{author:member});
    const removed = copy(added); removed.getMap('network').delete(id);
    model.validateNetwork(added,removed,{author:member});
    assert.throws(()=>model.validateNetwork(added,removed,{author:other}),/owner/);
    assert.throws(()=>model.validateNetwork(added,edited,{author:member,locked:true}),/owner/);
    const moderated = copy(added); moderated.getMap('network').set(id,resource(owner,{kind,createdBy:member,revision:1}));
    model.validateNetwork(added,moderated,{author:owner,isAdmin:true});
    const again = copy(moderated); again.getMap('network').set(id,resource(member,{kind,createdBy:member,revision:2}));
    model.validateNetwork(moderated,again,{author:member});
    const stolen = copy(added); stolen.getMap('network').set(id,resource(member,{kind,createdBy:other,revision:1}));
    assert.throws(()=>model.validateNetwork(added,stolen,{author:member}),/ownership/);
    for(const doc of [added,edited,removed,moderated,again,stolen])doc.destroy();
  }
  before.destroy();
});

test('network files accept a full-size template and still reject malformed base64', () => {
  const big = require('node:crypto').randomBytes(5 * 1024 * 1024).toString('base64');
  assert.equal(model.validFiles([{ path: 'Vault.integravault', base64: big }]), true);
  for (const bad of ['abc', 'ab=c', 'a===', 'ab$=', big + 'A']) assert.equal(model.validFiles([{ path: 'a.md', base64: bad }]), false, bad);
  for (const good of ['', 'QQ==', 'QUI=', 'QUJD']) assert.equal(model.validFiles([{ path: 'a.md', base64: good }]), true, good);
});
