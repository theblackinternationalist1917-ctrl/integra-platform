'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { NetworkDrops } = require('../src/main/networks/drops');
function fixture() {
  const values = new Map([['Note.md', '# Selected\n\nContent to share'], ['Private.md', 'Must stay private'], ['Template/Start.md', '# Start here'], ['Template/.secret', 'Never package this']]), reads = [];
  const vault = { root: '/solo', isOpen: true, generation: 1,
    checkPath: p => { if (typeof p !== 'string' || p.startsWith('/') || p.split('/').includes('..')) throw new Error('Invalid path'); return p; },
    tree: async () => [{ path: 'Note.md', kind: 'file' }, { path: 'Private.md', kind: 'file' }, { path: 'Template', kind: 'dir', children: [{ path: 'Template/Start.md', kind: 'file' }, { path: 'Template/.secret', kind: 'file' }] }],
    readBytes: async p => { reads.push(p); return Buffer.from(values.get(p)); } };
  const drops = new NetworkDrops(), token = crypto.randomUUID();
  return { vault, drops, token, reads, values };
}
test('network drops snapshot only granted paths and return a review draft before publication', async () => {
  const f = fixture(); f.drops.register(f.vault, { token: f.token, paths: ['Note.md'] });
  let flushed = 0;
  const draft = await f.drops.prepare(f.vault, f.token, 'core', async () => { flushed++; });
  assert.equal(flushed, 1); assert.equal(draft.body, '# Selected\n\nContent to share'); assert.equal(draft.title, 'Note');
  assert.deepEqual(f.reads, ['Note.md']); assert.equal(f.values.get('Private.md'), 'Must stay private');
});
test('unknown, expired and vault-switched drags cannot read another source', async () => {
  const f = fixture(); await assert.rejects(f.drops.prepare(f.vault, f.token, 'work', async () => {}), /Drag the file again/);
  f.drops.register(f.vault, { token: f.token, paths: ['Note.md'] }); f.vault.generation++;
  await assert.rejects(f.drops.prepare(f.vault, f.token, 'work', async () => {}), /Vault changed/); assert.deepEqual(f.reads, []);
  f.drops.now = () => Date.now() + 121000;
  await assert.rejects(f.drops.prepare(f.vault, f.token, 'work', async () => {}), /Drag the file again/);
});
test('folder drops reuse the portable vault-package format without hidden or unrelated files', async t => {
  const f = fixture(); f.drops.register(f.vault, { token: f.token, paths: ['Template'] });
  const draft = await f.drops.prepare(f.vault, f.token, 'vault-template', async () => {});
  assert.equal(draft.files[0].path, 'Template.integravault'); assert.deepEqual(f.reads, ['Template/Start.md']);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-dropped-package-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, draft.files[0].path); await fs.writeFile(file, Buffer.from(draft.files[0].base64, 'base64'));
  const contents = [];
  await require('../src/main/packages/container').readPackage(file, { expectKind: 'vault', onEntry: async (entry, bytes) => contents.push([entry.path, bytes.toString()]) });
  assert.deepEqual(contents, [['Start.md', '# Start here']]);
});
test('a package drop must match its target type and all drops obey snapshot limits', async () => {
  const f = fixture(); f.drops.register(f.vault, { token: f.token, paths: ['Note.md'] });
  await assert.rejects(f.drops.prepare(f.vault, f.token, 'plan', async () => {}), /does not match/);
  f.values.set('Note.md', Buffer.alloc(5 * 1024 * 1024 + 1));
  await assert.rejects(f.drops.prepare(f.vault, f.token, 'work', async () => {}), /5 MB/);
});
