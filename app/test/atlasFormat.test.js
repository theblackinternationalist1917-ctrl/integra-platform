'use strict';
/* Plan 02 §5.1: the atlas format reads every fault without dropping text, edits by whole lines, keeps both lines
   when two people edit one feature at once (through a real Yjs merge), and the store works on a sealed vault. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Y = require('yjs');
const format = require('../src/main/atlas/format');
const { AtlasStore } = require('../src/main/atlas/store');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

const point = (id, lon, lat, props = {}) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props });

test('reads lines, reporting each fault and keeping the text', () => {
  const text = [format.lineOf(point('a', 1, 2)), '{not json', JSON.stringify(point('b', 400, 2)), format.lineOf(point('c', 3, 4))].join('\n');
  const r = format.readLines(text);
  assert.deepEqual(r.features.map((f) => f.id), ['a', 'c']);
  assert.equal(r.faults.length, 2);
  assert.match(r.faults[1].why, /out of range/);
  const edited = format.editLines(text, { put: [point('a', 5, 6)], remove: ['c'] });
  assert.ok(edited.includes('{not json'), 'unreadable lines are kept');
  assert.equal(format.readLines(edited).features.find((f) => f.id === 'a').geometry.coordinates[0], 5);
  assert.ok(!format.readLines(edited).features.some((f) => f.id === 'c'));
});

test('two people editing one feature at once keep both lines, through the bridge merge (line mode)', () => {
  const { mergeInto, isLineFile } = require('../src/main/collab/textMerge');
  assert.ok(isLineFile('X.atlas/layers/drawn.geojsonl'));
  const base = `${format.lineOf(point('a', 1, 1))}\n${format.lineOf(point('b', 2, 2))}\n`;
  const docA = new Y.Doc(); docA.getText('t').insert(0, base);
  const docB = new Y.Doc(); Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
  // Each computer's atlas writes the file whole; the bridge folds the disk change into the shared text.
  for (const [doc, lon] of [[docA, 10], [docB, 20]]) {
    const disk = format.editLines(base, { put: [point('a', lon, 1)] });
    mergeInto(doc.getText('t'), base, disk, 'disk', { lines: true });
  }
  Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB)); Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
  const merged = docA.getText('t').toString();
  assert.equal(merged, docB.getText('t').toString());
  const r = format.readLines(merged);
  assert.deepEqual(r.faults, [], 'no line is corrupted');
  assert.deepEqual(r.doubles, ['a']);
  assert.deepEqual(r.features.filter((f) => f.id === 'a').map((f) => f.geometry.coordinates[0]).sort((x, y) => x - y), [10, 20]);
  assert.ok(r.features.some((f) => f.id === 'b'));
});

test('a manifest with bad layers keeps the good ones and says what was wrong', () => {
  const { manifest, faults } = format.readManifest(JSON.stringify({ version: 1, view: { center: [500, 0], zoom: 3 }, layers: [
    { id: 'ok', kind: 'drawn', name: 'Fine' }, { id: '../x', kind: 'drawn' }, { id: 'odd', kind: 'magic' }, { id: 'sneaky', kind: 'drawn', file: '../../etc' },
  ], extra: 'kept' }));
  assert.deepEqual(manifest.layers.map((l) => l.id), ['ok']);
  assert.equal(faults.length, 3);
  assert.equal(manifest.view.center[0], 180);
  assert.equal(manifest.extra, 'kept');
});

test('the store creates, edits and reopens an atlas in a sealed vault', async (t) => {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-')), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault(); await vault.openSealed(backend, root);
  t.after(() => vault.close());
  const store = new AtlasStore(vault);
  const made = await store.create('', 'Fossil finance');
  assert.equal(made.path, 'Fossil finance.atlas');
  assert.equal((await store.create('', 'Fossil finance')).path, 'Fossil finance (2).atlas');
  await store.edit(made.path, 'drawn', { put: [point('p1', 106.8, -6.2, { title: 'Jakarta' })] });
  const layer = await store.addLayer(made.path, 'Field notes');
  assert.equal(layer.id, 'field-notes');
  await store.saveManifest(made.path, { view: { center: [106, -6], zoom: 5 }, layers: [{ id: 'field-notes', visible: false }] });
  const atlas = await store.open(made.path);
  assert.equal(atlas.layers.find((l) => l.id === 'drawn').features[0].properties.title, 'Jakarta');
  assert.deepEqual(atlas.layers.map((l) => l.id), ['field-notes', 'drawn'], 'order follows the patch and no layer is lost');
  assert.equal(atlas.manifest.view.zoom, 5);
  assert.deepEqual((await store.list()).map((a) => a.title), ['Fossil finance', 'Fossil finance (2)']);
  await assert.rejects(store.edit(made.path, 'drawn', { put: [point('bad', 999, 0)] }), /refused/);
  await assert.rejects(store.open('Notes'), /not an atlas/);
});
