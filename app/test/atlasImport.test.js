'use strict';
/* Plan 02 stage 2: tables and map files into data layers, offline places, annotations that survive, exports. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const tabular = require('../src/main/atlas/tabular');
const geo = require('../src/main/atlas/geo');
const { suggest, toFeatures } = require('../src/main/atlas/importer');
const { AtlasStore } = require('../src/main/atlas/store');
const { Vault } = require('../src/main/vault');

test('CSV: quotes, doubled quotes, newlines in fields, the separator sniffed', () => {
  const text = 'name;country;note\n"Smith; Jones";Indonesia;"said ""hi""\nthen left"\nPlain;France;x\n';
  assert.equal(tabular.sniff(text), ';');
  const rows = tabular.parseCsv(text, ';');
  assert.deepEqual(rows[1], ['Smith; Jones', 'Indonesia', 'said "hi"\nthen left']);
  const { headers, records } = tabular.asRecords(tabular.parseCsv('a,a,,b\n1,2,3,4\n'));
  assert.deepEqual(headers, ['a', 'a (2)', 'Column 3', 'b']);
  assert.equal(records[0]['a (2)'], '2');
});

test('XLSX values come out of an Excel-shaped workbook', async () => {
  const { excelLikeWorkbook } = await import('./xlsxFixture.mjs');
  const sheets = tabular.readXlsx(Buffer.from(excelLikeWorkbook()));
  assert.ok(sheets.length >= 2);
  assert.ok(sheets[0].rows.length > 2);
  assert.ok(sheets[1].rows.flat().includes('Tax'));
});

test('a workbook with entities is refused', () => {
  const { zipSync, strToU8 } = require('fflate');
  const bad = zipSync({ 'xl/workbook.xml': strToU8('<!DOCTYPE x [<!ENTITY a "b">]><workbook/>') });
  assert.throws(() => tabular.readXlsx(Buffer.from(bad)), /entities/);
});

test('rows become features: coordinates first, else city, else country, the rest listed with reasons', () => {
  const rows = [
    { Project: 'Mine A', Latitude: '-6.2', Longitude: '106.8', Country: 'Indonesia', City: '' },
    { Project: 'Port B', Latitude: '', Longitude: '', Country: 'France', City: 'Paris' },
    { Project: 'Field C', Latitude: '', Longitude: '', Country: 'DR Congo', City: '' },
    { Project: 'Nowhere', Latitude: '', Longitude: '', Country: 'Atlantis', City: '' },
  ];
  const headers = Object.keys(rows[0]);
  const m = suggest(headers);
  assert.deepEqual([m.title, m.lat, m.lon, m.country, m.place], ['Project', 'Latitude', 'Longitude', 'Country', 'City']);
  const out = toFeatures(rows, m, headers);
  assert.deepEqual(out.counts, { exact: 1, city: 1, country: 1 });
  assert.equal(out.features[1].properties.precision, 'city');
  assert.equal(out.features[2].properties.precision, 'country');
  assert.equal(out.unplaced.length, 1);
  assert.equal(out.unplaced[0].title, 'Nowhere');
  assert.throws(() => toFeatures(rows, { title: 'Project' }, headers), /latitude and longitude, or a country/);
});

test('KML and GPX become features with titles and notes', () => {
  const kml = '<kml><Document><Placemark id="m1"><name>Mine</name><description>Open pit</description><ExtendedData><Data name="Owner"><value>X Corp</value></Data></ExtendedData><Point><coordinates>106.8,-6.2,0</coordinates></Point></Placemark><Placemark><name>Road</name><LineString><coordinates>1,1 2,2 3,3</coordinates></LineString></Placemark></Document></kml>';
  const k = geo.fromKml(kml);
  assert.deepEqual(k.features.map((f) => [f.id, f.properties.title, f.geometry.type]), [['m1', 'Mine', 'Point'], [k.features[1].id, 'Road', 'LineString']]);
  assert.equal(k.features[0].properties.Owner, 'X Corp');
  const g = geo.fromGpx('<gpx><wpt lat="51.5" lon="-0.1"><name>London</name></wpt><trk><name>Walk</name><trkseg><trkpt lat="1" lon="1"/><trkpt lat="2" lon="2"/></trkseg></trk></gpx>');
  assert.deepEqual(g.features.map((f) => f.geometry.type), ['Point', 'LineString']);
  assert.throws(() => geo.fromKml('<!DOCTYPE kml [<!ENTITY x "y">]><kml/>'), /entities/);
  const bad = geo.fromGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [999, 0] } }, { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 1] } }] }));
  assert.equal(bad.features.length, 1); assert.equal(bad.faults.length, 1);
});

test('exports read back: GeoJSON, CSV with coordinates, KML', () => {
  const features = [{ type: 'Feature', id: 'a', geometry: { type: 'Point', coordinates: [1.5, 2.5] }, properties: { title: 'A, "quoted"', note: 'n' } }];
  assert.equal(geo.fromGeoJson(geo.writeGeo('geojson', features)).features[0].properties.title, 'A, "quoted"');
  const csv = tabular.asRecords(tabular.parseCsv(geo.writeGeo('csv', features)));
  assert.deepEqual([csv.records[0].longitude, csv.records[0].latitude, csv.records[0].title], ['1.5', '2.5', 'A, "quoted"']);
  assert.equal(geo.fromKml(geo.writeGeo('kml', features)).features[0].properties.title, 'A, "quoted"');
});

test('a data layer keeps its snapshot; annotations change what shows and survive; orphans are kept', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-data-'));
  const vault = new Vault(); await vault.open(dir);
  t.after(async () => { await vault.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const store = new AtlasStore(vault);
  const { path: rel } = await store.create('', 'Data');
  const features = [{ type: 'Feature', id: 'p1', geometry: { type: 'Point', coordinates: [1, 1] }, properties: { title: 'One' } }, { type: 'Feature', id: 'p2', geometry: { type: 'Point', coordinates: [2, 2] }, properties: { title: 'Two' } }];
  const layer = await store.addDataLayer(rel, { name: 'Carbon bombs', features, source: { title: 'Carbon Bombs', redistributable: false } });
  await store.annotate(rel, `${layer.id}:p1`, { title: 'One (checked)', note: 'Seen in report', at: [1.5, 1.5] });
  await store.annotate(rel, `${layer.id}:p2`, { hidden: true });
  await store.annotate(rel, `${layer.id}:gone`, { note: 'about a feature no longer in the source' });
  const atlas = await store.open(rel);
  const data = atlas.layers.find((l) => l.id === layer.id);
  assert.deepEqual(data.features.map((f) => [f.id, f.properties.title, f.geometry.coordinates[0]]), [['p1', 'One (checked)', 1.5]]);
  assert.deepEqual(data.orphans, [`${layer.id}:gone`]);
  const snapshot = JSON.parse(await fs.readFile(path.join(dir, rel, data.file), 'utf8'));
  assert.equal(snapshot.features[0].properties.title, 'One', 'the snapshot itself is never edited');
  await assert.rejects(store.edit(rel, layer.id, { put: [features[0]] }), /notes and corrections/);
  await store.annotate(rel, `${layer.id}:p2`, null);
  assert.equal((await store.open(rel)).layers.find((l) => l.id === layer.id).features.length, 2);
});
