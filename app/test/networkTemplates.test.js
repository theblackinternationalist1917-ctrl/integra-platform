'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const model = require('../src/main/collab/network');
const content = require('../src/main/networks/content');
const { room, connect, until } = require('./collabRoom');
const profile = { version: 1, name: 'Templates', about: '', contributors: [], revision: 0 };

async function folder(base, files) {
  const root = path.join(base, 'source');
  for (const [rel, bytes] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), bytes); }
  return root;
}
const objects = async shared => { const out = []; const base = path.join(shared.dataDir, shared.id, 'library', 'objects');
  for (const shard of await fs.readdir(base).catch(() => [])) out.push(...await fs.readdir(path.join(base, shard))); return out; };

test('a vault template larger than the old library cap is listed at once and its files arrive only on demand', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('member');
  await model.mutate(a, map => map.set('profile', profile));
  const big = crypto.randomBytes(12 * 1024 * 1024); // over the 8 MB that used to hold the whole library
  const source = await folder(r.base, { 'Notes/Start.md': '# Start\n', 'Media/scan.pdf': big, 'Draft.docx': 'docx bytes', '.obsidian/app.json': '{}', 'run.sh': 'echo' });
  const { ref, skipped } = await content.snapshot(a, content.folderSources(source));
  assert.deepEqual(skipped, ['run.sh']);
  assert.equal(ref.files, 3);
  const id = await model.saveResource(a, { kind: 'vault-template', title: 'Big vault', revision: -1, files: [content.refFile('Big vault', ref)] });
  assert.ok(Buffer.byteLength(JSON.stringify(a.docs.index.getMap('network').get(id))) < 2000, 'the index carries a reference, not bytes');

  connect(a, b);
  await until(() => b.permissions.ready && b.docs.index.getMap('network').has(id));
  const got = content.parseRef(b.docs.index.getMap('network').get(id));
  assert.deepEqual(got, ref);
  const list = await content.manifest(b, got);
  assert.deepEqual(list.map(f => f.path), ['Draft.docx', 'Media/scan.pdf', 'Notes/Start.md']);
  assert.equal((await objects(b)).length, 1, 'only the file list came over');

  const note = list.find(f => f.path === 'Notes/Start.md');
  assert.equal((await content.fileBytes(b, note)).toString(), '# Start\n');
  assert.equal((await objects(b)).length, 2, 'opening one file fetches that file alone');

  const scan = list.find(f => f.path === 'Media/scan.pdf');
  assert.ok((await content.fileBytes(b, scan, 64 * 1024 * 1024)).equals(big));
});

test('a fetch fails plainly when nobody online holds the files, and damaged or unasked objects are never kept', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('member');
  await model.mutate(a, map => map.set('profile', profile));
  const source = await folder(r.base, { 'a.md': 'alpha' });
  const { ref } = await content.snapshot(a, content.folderSources(source));
  const id = await model.saveResource(a, { kind: 'vault-template', title: 'Small', revision: -1, files: [content.refFile('Small', ref)] });
  const link = connect(a, b);
  await until(() => b.permissions.ready && b.docs.index.getMap('network').has(id));
  const [entry] = await content.manifest(b, ref);
  // The publisher lost its copy: asking is answered with "not held", and the error says what to do.
  await fs.rm(content.storeFor(a).file(entry.sha256));
  await assert.rejects(content.fileBytes(b, entry), /No member online has this template/);
  // An object no template names is not served, even when held.
  const stray = await content.storeFor(a).putBytes(Buffer.from('private'));
  await assert.rejects(require('../src/main/collab/libraryTransfer').fetch(b, stray.sha256, 7), /No member online/);
  link.close();
  await assert.rejects(content.fileBytes(b, entry), /No member online/);
});

test('removing a template frees its objects; the cache keeps to its budget but never drops what this device published', async t => {
  const r = await room(t), a = await r.member('creator');
  await model.mutate(a, map => map.set('profile', profile));
  const { ref } = await content.snapshot(a, content.folderSources(await folder(r.base, { 'x.md': 'x', 'y.md': 'y' })));
  const id = await model.saveResource(a, { kind: 'vault-template', title: 'T', revision: -1, files: [content.refFile('T', ref)] });
  a.libraryStore.budget = 0;
  await content.tidy(a);
  assert.equal((await objects(a)).length, 3, 'pinned: the publisher is the source');
  await model.mutate(a, map => map.delete(id));
  await content.tidy(a);
  assert.equal((await objects(a)).length, 0);
});

test('template references are small, validated, and older inline packages are left alone', () => {
  const ref = { v: 1, manifest: 'a'.repeat(64), files: 2, bytes: 10 };
  const item = { kind: 'vault-template', files: [content.refFile('Name: with / odd "chars"', ref)] };
  assert.deepEqual(content.parseRef(item), ref);
  assert.ok(model.validFiles(item.files));
  assert.equal(content.parseRef({ kind: 'vault-template', files: [{ path: 'Old.integravault', base64: 'AAAA' }] }), null);
  assert.equal(content.parseRef({ kind: 'vault-template', files: [{ path: 'x.integraref', base64: Buffer.from('{"v":2}').toString('base64') }] }), null);
  assert.throws(() => content.parseManifest(Buffer.from(JSON.stringify({ v: 1, files: [{ path: '../x.md', size: 10, sha256: 'b'.repeat(64) }, { path: 'y.md', size: 0, sha256: 'c'.repeat(64) }] })), ref), /damaged/);
  assert.equal(content.templatePath('Notes/a.md'), true);
  assert.equal(content.templatePath('Draft.slides'), true);
  assert.equal(content.templatePath('tool.app/Contents/x'), false);
  assert.equal(content.templatePath('.hidden/a.md'), false);
});

test('a member previews one template file on demand and Add writes the whole template into their vault', async t => {
  const r = await room(t), a = await r.member('creator'), b = await r.member('member');
  await model.mutate(a, map => map.set('profile', profile));
  const source = await folder(r.base, { 'Read me.md': '# Hello', 'Drafts/One.md': 'one', 'Data/table.csv': 'a,b', 'Deck.slides': 'slides' });
  const { ref } = await content.snapshot(a, content.folderSources(source));
  const id = await model.saveResource(a, { kind: 'vault-template', title: 'Writing space', revision: -1, files: [content.refFile('Writing space', ref)] });
  connect(a, b);
  await until(() => b.permissions.ready && b.docs.index.getMap('network').has(id));
  const { Vault } = require('../src/main/vault'), { NetworkLibrary } = require('../src/main/networks/library');
  const root = path.join(r.base, 'Personal'); await fs.mkdir(root); const vault = new Vault(); await vault.open(root); t.after(() => vault.close());
  const networks = { resource: async () => b.docs.index.getMap('network').get(id), current: async () => b };
  const library = new NetworkLibrary({ networks, getVault: () => vault, trash: file => fs.rm(file) });
  const preview = await library.preview('n', id);
  assert.deepEqual(preview.template, { files: 4, bytes: ref.bytes });
  assert.ok(preview.files.every(f => f.type === 'pending'));
  const one = await library.previewFile('n', id, { path: 'Read me.md', revision: preview.revision });
  assert.equal(one.text, '# Hello');
  await assert.rejects(library.previewFile('n', id, { path: '../x', revision: preview.revision }), /not in this template/);
  const added = await library.add(preview.token);
  assert.equal(added.files, 4);
  assert.equal(await fs.readFile(path.join(root, added.folder, 'Drafts/One.md'), 'utf8'), 'one');
  assert.equal(await fs.readFile(path.join(root, added.folder, 'Deck.slides'), 'utf8'), 'slides');
});

test('a folder dragged from the vault publishes through the vault, as a reference', async t => {
  const r = await room(t), a = await r.member('creator');
  const { Vault } = require('../src/main/vault'), { capture } = require('../src/main/vaultBoundary');
  const root = path.join(r.base, 'Mine'); await fs.mkdir(path.join(root, 'Space', 'Notes'), { recursive: true });
  await fs.writeFile(path.join(root, 'Space', 'Notes', 'a.md'), 'alpha'); await fs.writeFile(path.join(root, 'Space', 'b.slides'), 'deck');
  const vault = new Vault(); await vault.open(root); t.after(() => vault.close());
  const [file] = await require('../src/main/networks/dropFiles').snapshot(vault, capture(vault), ['Space'], 'vault-template', a);
  assert.equal(file.path, 'Space.integraref');
  const ref = content.parseRef({ kind: 'vault-template', files: [file] });
  assert.deepEqual((await content.manifest(a, ref)).map(f => f.path), ['b.slides', 'Notes/a.md']);
});
