'use strict';
/* Byte ranges for the vault's media, which is what lets a video seek. */
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('ranges: whole, open-ended, suffix, clamped, and refused', () => {
  // The handler module needs Electron only through its caller; parseRange is plain.
  const { parseRange } = require('../src/main/mediaProtocol.js');
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=500-', 1000), { start: 500, end: 999 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=900-5000', 1000), { start: 900, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), null);
  assert.equal(parseRange('items=0-1', 1000), null);
});

test('migrated media serves native bytes and ranges, preserves physical targets and fences vault switches', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { Vault } = require('../src/main/vault');
  const { VaultDocs } = require('../src/main/collab/docs');
  const { resolveAlias } = require('../src/main/collab/linkAliases');
  const { mediaHandler } = require('../src/main/mediaProtocol');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-alias-')), vault = new Vault();
  await vault.open(root);
  const docs = new VaultDocs({ store: null, vaultId: '' }), id = 'ab'.repeat(16);
  t.after(async () => { docs.index.destroy(); await vault.close(); await fs.rm(root, { recursive: true, force: true }); });
  docs.files.set(id, { path: 'What?.png', kind: 'blob' });
  const target = docs.layout().get(id); await fs.writeFile(path.join(root, target), 'image-bytes');
  const handler = mediaHandler(vault, rel => resolveAlias(rel, docs));
  const request = (rel, headers = {}) => new Request(`integra-media://vault/${encodeURIComponent(rel)}`, { headers });
  let response = await handler(request('What?.png'));
  assert.equal(response.status, 200); assert.equal(await response.text(), 'image-bytes');
  response = await handler(request('What?.png', { range: 'bytes=0-4' }));
  assert.equal(response.status, 206); assert.equal(await response.text(), 'image');
  assert.equal(response.headers.get('content-type'), 'image/png');
  docs.files.set('cd'.repeat(16), { path: 'What?.png', kind: 'blob' });
  assert.equal((await handler(request('What?.png'))).status, 403);
  docs.files.delete('cd'.repeat(16));
  assert.equal(resolveAlias(target, docs), target);
  const switched = mediaHandler(vault, async rel => { vault.generation++; return resolveAlias(rel, docs); });
  assert.equal((await switched(request('What?.png'))).status, 403);
  const escape = mediaHandler(vault, async () => '../outside.png');
  assert.equal((await escape(request('What?.png'))).status, 403);
  docs.files.set('ef'.repeat(16), { path: 'Safe/Source.md', originalPath: 'CON/Source.md', kind: 'text' });
  docs.files.set('12'.repeat(16), { path: 'Safe/Image.png', originalPath: 'CON/Image.png', kind: 'blob' });
  await fs.mkdir(path.join(root, 'Safe')); await fs.writeFile(path.join(root, 'Safe/Image.png'), 'relative-image');
  const relative = mediaHandler(vault, (rel, context) => resolveAlias(rel, docs, context));
  response = await relative(new Request('integra-media://vault/Safe/Image.png?from=Safe%2FSource.md&link=Image.png'));
  assert.equal(response.status, 200); assert.equal(await response.text(), 'relative-image');
  assert.equal(resolveAlias('Safe/Image.png', docs, { from: 'Safe/Source.md', link: '../../../../outside.png' }), 'Safe/Image.png');
});
