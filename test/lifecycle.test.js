import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readModuleManifest } from '../src/load-module.js';
import { createRegistry } from '../src/registry.js';
import { openLocalStore } from '../src/local-store.js';

const example = new URL('../examples/bulletin/module.json', import.meta.url);

test('deactivation permanently revokes old handles and preserves stored records', async t => {
  const store = openLocalStore(':memory:');
  t.after(() => store.close());
  const registry = createRegistry(store, () => true);
  const manifest = await readModuleManifest(example);
  const first = registry.enable(manifest);
  assert.equal(registry.get(manifest.id), first);
  assert.throws(() => registry.enable(manifest), /already active/);
  const values = { title: 'test', description: 'round trip' };
  const item = await first.create(values);
  registry.disable(manifest.id);
  assert.equal(registry.get(manifest.id), null);
  const second = registry.enable(manifest);
  await assert.rejects(first.create(values), /denied/);
  await assert.rejects(first.read(item.recordId), /denied/);
  assert.deepEqual(await second.read(item.recordId), values);
});

test('manifest file loader rejects unsupported entries, invalid JSON and oversize input', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'integra-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'module.json');
  const manifest = await readModuleManifest(example);
  for (const body of [JSON.stringify({ ...manifest, main: 'main.js' }), '{', ' '.repeat(16385)]) {
    await writeFile(path, body);
    await assert.rejects(readModuleManifest(path));
  }
});
