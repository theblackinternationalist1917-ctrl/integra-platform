'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const files = require('../src/main/vaultFiles');
const { VaultHost, hash } = require('../src/main/vaultHost');
const { Media } = require('../src/main/media');
const { registerPdfFiles } = require('../src/main/pdfFiles');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-write-permissions-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'Note.md'), 'original');
  await fs.writeFile(path.join(root, 'Paper.pdf'), '%PDF-1.7\noriginal\n%%EOF\n');
  const vault = new Vault(); await vault.open(root);
  t.after(async () => { await vault.close(); await fs.rm(base, { recursive: true, force: true }); });
  return { base, root, vault };
}

test('read-only policy blocks note writes, force writes and metadata while reads remain available', async t => {
  const { vault, root } = await fixture(t);
  vault.writePermission = () => ({ allowed: false, reason: 'Vault locked', policyHash: 'lock' });
  assert.equal((await vault.read('Note.md')).content, 'original');
  await assert.rejects(vault.write('Note.md', 'destroyed'), /Vault locked/);
  await assert.rejects(vault.writeForce('Note.md', 'destroyed'), /Vault locked/);
  await assert.rejects(vault.create('New.md', 'new'), /Vault locked/);
  await assert.rejects(vault.rename('Note.md', 'Gone.md'), /Vault locked/);
  assert.equal(await fs.readFile(path.join(root, 'Note.md'), 'utf8'), 'original');
  assert.equal(await fs.access(path.join(root, 'New.md')).then(() => true, () => false), false);
});

test('a write cannot cross a permissions generation even when the new generation allows writing', async t => {
  const { vault, root } = await fixture(t);
  await vault.read('Note.md');
  let checks = 0;
  vault.writePermission = () => ({ allowed: true, policyHash: ++checks === 1 ? 'before' : 'after' });
  await assert.rejects(vault.write('Note.md', 'crossed'), /permissions changed/);
  assert.equal(await fs.readFile(path.join(root, 'Note.md'), 'utf8'), 'original');
});

test('file imports, copies, folders and pasted attachments cannot bypass lockdown', async t => {
  const { vault, base, root } = await fixture(t);
  const outside = path.join(base, 'Outside.md'); await fs.writeFile(outside, 'outside');
  vault.writePermission = () => ({ allowed: false, reason: 'Vault locked', policyHash: 'lock' });
  await assert.rejects(files.mkdir(vault, '', 'new'), /Vault locked/);
  await assert.rejects(files.duplicate(vault, 'Note.md'), /Vault locked/);
  await assert.rejects(files.importFiles(vault, [outside], ''), /Vault locked/);
  await assert.rejects(new Media(vault).store(Buffer.from('image'), 'image/png', 'Note.md'), /Vault locked/);
  assert.deepEqual((await fs.readdir(root)).sort(), ['Note.md', 'Paper.pdf']);
});

test('an assistant proposal cannot bypass read-only and is rechecked before filesystem replacement', async t => {
  const { vault, root } = await fixture(t);
  const host = new VaultHost(vault, { forget() {} });
  const current = await host.read('Note.md');
  const proposal = { path: 'Note.md', exists: true, old_hash: current.revision,
    editor_revision: null, new_text: 'changed', new_hash: hash('changed') };
  vault.writePermission = () => ({ allowed: false, reason: 'Read only', policyHash: 'lock' });
  await assert.rejects(host.apply(proposal), /Read only/);
  let checks = 0;
  vault.writePermission = () => ({ allowed: true, policyHash: ++checks < 3 ? 'before' : 'after' });
  await assert.rejects(host.apply(proposal), /permissions changed/);
  assert.equal(await fs.readFile(path.join(root, 'Note.md'), 'utf8'), 'original');
});

test('PDF annotation, PDF copies and original restoration obey shared write permissions', async t => {
  const { vault, base, root } = await fixture(t), handlers = new Map();
  registerPdfFiles({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, vault, userData: path.join(base, 'app') });
  const call = (name, ...args) => handlers.get(`pdfFile:${name}`)({}, ...args);
  const original = await call('read', 'Paper.pdf');
  const pdf = new Uint8Array(Buffer.from('%PDF-1.7\nchanged\n%%EOF\n'));
  await call('write', 'Paper.pdf', pdf, original);
  vault.writePermission = () => ({ allowed: false, reason: 'Read only', policyHash: 'lock' });
  await assert.rejects(call('write', 'Paper.pdf', pdf, original), /Read only/);
  await assert.rejects(call('create', 'Paper.pdf', pdf, 'Copy.pdf'), /Read only/);
  await assert.rejects(call('revert', 'Paper.pdf'), /Read only/);
  assert.match(await fs.readFile(path.join(root, 'Paper.pdf'), 'utf8'), /changed/);
  assert.equal(await fs.access(path.join(root, 'Copy.pdf')).then(() => true, () => false), false);
});
