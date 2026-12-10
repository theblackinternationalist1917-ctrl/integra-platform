import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountModule } from '../src/host.js';
import { openLocalStore } from '../src/local-store.js';

const manifest = JSON.parse(readFileSync(new URL('../examples/bulletin/module.json', import.meta.url)));
const values = { title: 'Help wanted', description: 'Review the guide' };

test('a standalone manifest produces durable records with vault-compatible links', async t => {
  const root = mkdtempSync(join(tmpdir(), 'integra-module-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filename = join(root, 'store.sqlite');
  let store = openLocalStore(filename);
  let receipt;
  try {
    receipt = await mountModule(manifest, store, () => true).create(values);
    assert.equal(receipt.link, '[[' + receipt.path.slice(0, -3) + ']]');
  } finally { store.close(); }
  store = openLocalStore(filename);
  try {
    assert.deepEqual(await mountModule(manifest, store, () => true).read(receipt.recordId), values);
  } finally { store.close(); }
});

test('host rejects invalid manifests, undeclared fields and revoked grants', async () => {
  const store = openLocalStore(':memory:');
  try {
    assert.throws(() => mountModule({ ...manifest, id: '../elsewhere' }, store, () => true));
    let grant = true;
    const api = mountModule(manifest, store, () => grant);
    await assert.rejects(api.create({ ...values, extra: 'unexpected' }), /declared/);
    const { recordId } = await api.create(values);
    grant = false;
    await assert.rejects(api.read(recordId), /denied/);
    await assert.rejects(api.create(values), /denied/);
    await assert.rejects(api.read('../escape'), /Invalid record ID/);
  } finally { store.close(); }
});
