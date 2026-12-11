import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRegistry } from '../src/registry.js';
import { resolveEdition } from '../src/edition.js';

const manifest = id => ({
  id, format: 'integra.module.preview/1', record: { kind: 'entry', fields: ['title'] }
});

test('a partial installation can add and remove a suite while preserving independent records', async () => {
  const packages = new Map([['integra.productivity', { manifest: manifest('integra.productivity') }]]);
  const records = new Map();
  const registry = createRegistry({ create: (path, value) => records.set(path, value), read: path => records.get(path) }, () => true);
  registry.enableEdition(['integra.productivity'], packages);
  const productivity = registry.get('integra.productivity');
  const note = await productivity.create({ title: 'A note' });
  assert.equal(registry.get('integra.community'), null);
  packages.set('integra.community', { manifest: manifest('integra.community') });
  registry.enableEdition(['integra.community'], packages);
  const community = registry.get('integra.community');
  const post = await community.create({ title: 'A post' });
  registry.disable('integra.community');
  await assert.rejects(community.read(post.recordId), /denied/i);
  assert.deepEqual(await productivity.read(note.recordId), { title: 'A note' });
  registry.enableEdition(['integra.community'], packages);
  assert.deepEqual(await registry.get('integra.community').read(post.recordId), { title: 'A post' });
});

test('edition activation checks required dependencies and rolls back failed activation', () => {
  const packages = new Map([
    ['integra.catalog', { manifest: manifest('integra.catalog') }],
    ['integra.community', { manifest: {}, requires: ['integra.catalog'] }]
  ]);
  const registry = createRegistry({}, () => true);
  assert.throws(() => registry.enableEdition(['integra.community'], packages), /identity mismatch/);
  assert.equal(registry.get('integra.catalog'), null);
  packages.get('integra.community').manifest = manifest('integra.community');
  assert.deepEqual(registry.enableEdition(['integra.community'], packages), ['integra.catalog', 'integra.community']);
  assert.throws(() => registry.disable('integra.catalog'), /requires/);
  packages.get('integra.catalog').requires = ['integra.community'];
  assert.throws(() => resolveEdition(['integra.community'], packages), /Circular/);
  packages.delete('integra.catalog');
  assert.throws(() => resolveEdition(['integra.community'], packages), /Missing module/);
});
