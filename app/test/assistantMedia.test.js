'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAssistantMedia, MAX_BYTES } = require('../src/main/assistantMedia');
const { mediaHandler } = require('../src/main/mediaProtocol');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM1sAAAAASUVORK5CYII=', 'base64');

test('cached media survives reopening, deduplicates, and supports playback byte ranges without a vault', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = createAssistantMedia(root), store = cache.hostCalls['media.store'];
  const result = await store({ mime: 'image/png', data: PNG.toString('base64') });
  assert.equal((await store({ mime: 'image/png', data: PNG.toString('base64') })).url, result.url);
  assert.equal((await fs.readdir(cache.dir)).length, 1);
  const reopened = createAssistantMedia(root);
  const handle = mediaHandler({ isOpen: false }, undefined, { assistantDir: reopened.dir });
  const response = await handle(new Request(result.url));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  const partial = await handle(new Request(result.url, { headers: { Range: 'bytes=2-6' } }));
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 2-6/${PNG.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), PNG.subarray(2, 7));
  assert.equal((await handle(new Request('integra-media://assistant/other.png'))).status, 404);
  const outside = path.join(root, 'outside.png'); await fs.writeFile(outside, PNG);
  const escaped = 'f'.repeat(64) + '.png'; await fs.symlink(outside, path.join(cache.dir, escaped));
  assert.equal((await handle(new Request('integra-media://assistant/' + escaped))).status, 403);
});

test('vault migration resolution remains supported and a vault switch cancels pending reads', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'renamed.png'), PNG);
  const vault = { root, generation: 1, isOpen: true, resolve: rel => path.join(root, rel) };
  const request = new Request('integra-media://vault/old.png?from=note.md');
  const handle = mediaHandler(vault, async (rel, refs) => {
    assert.equal(rel, 'old.png'); assert.equal(refs.from, 'note.md'); return 'renamed.png';
  });
  assert.deepEqual(Buffer.from(await (await handle(request)).arrayBuffer()), PNG);
  const switched = mediaHandler(vault, async () => { vault.generation++; return 'renamed.png'; });
  assert.equal((await switched(request)).status, 403);
});

test('media cache rejects pages, forged formats and oversized payloads before writing files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = createAssistantMedia(root), store = cache.hostCalls['media.store'];
  await assert.rejects(store({ mime: 'text/html', data: Buffer.from('<html>').toString('base64') }));
  await assert.rejects(store({ mime: 'image/png', data: Buffer.from('<script>alert(1)</script>').toString('base64') }));
  await assert.rejects(store({ mime: 'image/png', data: 'a'.repeat(Math.ceil(MAX_BYTES / 3) * 4 + 4) }));
  await assert.rejects(fs.stat(cache.dir), { code: 'ENOENT' });
});
