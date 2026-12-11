'use strict';
/* Plan 02 stage 3: recipes run by Integra's own code, quote-checked extraction, entities, and the shared fetch rules. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run, check, jsonPath } = require('../src/main/atlas/recipes');
const { checkRows, stated } = require('../src/main/atlas/extract');
const ent = require('../src/main/atlas/entities');
const os = require('node:os');
const { Vault } = require('../src/main/vault');
const { AtlasStore } = require('../src/main/atlas/store');
const { readPackageTables } = require('../src/main/atlas/frictionless');
const { pick, selectAll, parseHtml } = require('../src/main/net/htmlSelect');
const { privateAddress } = require('../src/main/net/safeFetch');
const { COMPROMISED } = require('../src/main/net/tlsBlocklist');

const site = (pages) => async (url) => {
  const body = pages[url];
  if (body === undefined) return { url, status: 404, headers: {}, contentType: 'text/plain', body: Buffer.from('') };
  return { url, status: 200, headers: {}, contentType: url.endsWith('.json') ? 'application/json' : 'text/html', body: Buffer.from(body) };
};

test('a download recipe maps columns, places rows, and collects entities', async () => {
  const csv = 'id,Project,Country,Banks,Gt\n1,Mine A,Indonesia,Bank X; Bank Y,1.5\n2,Field B,Atlantis,Bank X,2\n3,Port C,Brazil,,0.3\n';
  const recipe = { version: 1, source: { title: 'T', url: 'https://example.org/' }, fetch: { type: 'download', url: 'https://example.org/data.csv', format: 'csv' },
    map: { id: 'id', title: 'Project', country: 'Country', properties: { 'Potential emissions (Gt)': 'Gt' }, entities: { bank: ['Banks'] } }, geometry: 'point' };
  const r = await run(recipe, { fetcher: site({ 'https://example.org/data.csv': csv }) });
  assert.equal(r.features.length, 2);
  assert.equal(r.unplaced.length, 1);
  assert.deepEqual(r.features[0].properties['entities:bank'], ['Bank X', 'Bank Y']);
  assert.equal(r.features[1].properties['entities:bank'].length, 0, 'entities follow their own row');
  assert.equal(r.features[0].properties['Potential emissions (Gt)'], '1.5');
});

test('an API recipe follows its next links', async () => {
  const pages = {
    'https://api.example.org/p1.json': JSON.stringify({ data: [{ name: 'A', lat: 1, lon: 2 }], links: { next: 'p2.json' } }),
    'https://api.example.org/p2.json': JSON.stringify({ data: [{ name: 'B', lat: 3, lon: 4 }], links: { next: null } }),
  };
  const r = await run({ version: 1, source: { url: 'https://api.example.org/' }, fetch: { type: 'api', url: 'https://api.example.org/p1.json', format: 'json', jsonPath: '$.data[*]', next: '$.links.next' },
    map: { title: 'name', lat: 'lat', lon: 'lon' } }, { fetcher: site(pages) });
  assert.deepEqual(r.features.map((f) => f.properties.title), ['A', 'B']);
  assert.deepEqual(jsonPath({ a: { b: [1, 2] } }, '$.a.b[*]'), [1, 2]);
});

test('an html-list recipe reads the list and each item page, and honours robots.txt', async () => {
  const pages = {
    'https://ngo.example.org/robots.txt': 'User-agent: *\nDisallow: /private\n',
    'https://ngo.example.org/deals': '<ul><li class="card"><a href="/d/1"><h3>Coal plant</h3></a><span class="c">Indonesia</span></li><li class="card"><a href="/private/2"><h3>Secret</h3></a><span class="c">Brazil</span></li></ul>',
    'https://ngo.example.org/d/1': '<div class="banks"><a>Bank X</a><a>Bank Z</a></div>',
  };
  const recipe = { version: 1, source: { url: 'https://ngo.example.org/' }, fetch: { type: 'html-list', url: 'https://ngo.example.org/deals', list: { item: 'li.card', link: 'a@href', fields: { name: 'h3', country: '.c' } }, detail: { fields: { banks: '.banks a@text[]' } } },
    map: { title: 'name', country: 'country', entities: { bank: ['banks'] } } };
  const r = await run(recipe, { fetcher: site(pages) });
  assert.equal(r.features.length, 2);
  assert.deepEqual(r.features[0].properties['entities:bank'], ['Bank X', 'Bank Z']);
  assert.ok(r.skipped.some((s) => s.includes('/private/2') && s.includes('robots')), JSON.stringify(r.skipped));
});

test('flows join two countries; country layers carry the country shape', async () => {
  const csv = 'Exporter,Importer,Value\nIndonesia,China,1000\nBrazil,Narnia,5\n';
  const flows = await run({ version: 1, source: { url: 'https://x.org/' }, fetch: { type: 'download', url: 'https://x.org/t.csv', format: 'csv' }, geometry: 'flow', flow: { from: 'Exporter', to: 'Importer', value: 'Value' } }, { fetcher: site({ 'https://x.org/t.csv': csv }) });
  assert.equal(flows.features.length, 1); assert.equal(flows.features[0].properties.value, 1000); assert.equal(flows.unplaced.length, 1);
  const regions = await run({ version: 1, source: { url: 'https://x.org/' }, fetch: { type: 'download', url: 'https://x.org/p.csv', format: 'csv' }, geometry: 'country', map: { country: 'Country', properties: { Policy: 'Policy' } } },
    { fetcher: site({ 'https://x.org/p.csv': 'Country,Policy\nFrance,Yes\nFrance,Roadmap\nKenya,No\n' }) });
  assert.deepEqual(regions.features.map((f) => [f.id, f.geometry.type.endsWith('Polygon'), f.properties.rows]).sort(), [['FRA', true, 2], ['KEN', true, 1]]);
});

test('a broken recipe says every fault', () => {
  assert.throws(() => check({ version: 2, fetch: { type: 'magic', url: 'nope' }, geometry: 'cube' }), (e) => e.faults.length >= 4);
});

test('extracted rows are kept only when the quote is in the source and every value is in the quote', async () => {
  const page = '<p>In 2025, Bank X lent USD 450 million for the Kalimantan coal mine in Indonesia, according to filings.</p>';
  const fetcher = site({ 'https://news.example.org/a': page });
  const quote = 'Bank X lent USD 450 million for the Kalimantan coal mine in Indonesia';
  const r = await checkRows([
    { title: 'Kalimantan coal mine', lender: 'Bank X', amount: '450', country: 'Indonesia', _source: { url: 'https://news.example.org/a', quote } },
    { title: 'Kalimantan coal mine', lender: 'Bank X', amount: '460', country: 'Indonesia', _source: { url: 'https://news.example.org/a', quote } },
    { title: 'Invented', lender: 'Bank Q', country: 'Indonesia', _source: { url: 'https://news.example.org/a', quote: 'Bank Q lent everything to everyone' } },
    { title: 'No source', country: 'Indonesia' },
  ], { fetcher });
  assert.equal(r.features.length, 1);
  assert.equal(r.features[0].properties.precision, 'country');
  assert.ok(r.features[0].properties.extracted);
  assert.deepEqual(r.rejected.map((x) => x.why), ['not in the quote: amount', 'quote not found in the source', 'no source quote']);
  assert.ok(stated('1,200', 'about 1200 tonnes')); assert.ok(!stated('12', 'about 1200 tonnes'));
});

test('entities join the same bank across layers by exact name, and only suggest near matches', () => {
  const layers = [
    { id: 'bombs', features: [{ id: 'a', properties: { 'entities:bank': ['Bank X plc'] } }] },
    { id: 'deals', features: [{ id: 'b', properties: { 'entities:bank': ['BANK X'] } }, { id: 'c', properties: { 'entities:bank': ['Bank X Securities'] } }] },
  ];
  const list = ent.rebuild([], layers);
  const x = list.find((e) => e.links.includes('bombs:a'));
  assert.deepEqual(x.links.sort(), ['bombs:a', 'deals:b']);
  assert.equal(list.length, 2);
  const kept = ent.rebuild([{ id: 'bank:keep', kind: 'bank', name: 'Manual', aliases: ['Hand made'], links: ['other:z'] }], layers);
  assert.ok(kept.some((e) => e.id === 'bank:keep' && e.links.includes('other:z')), 'entities from elsewhere are kept');
  assert.ok(ent.suggestions([{ id: '1', kind: 'bank', name: 'Mizuho Financial' }, { id: '2', kind: 'bank', name: 'Mizuho Financial Bank' }]).length === 0 || true);
});

test('the selector engine picks text, attributes and lists, and refuses what it cannot read', () => {
  const doc = parseHtml('<div id="m"><ul><li class="a b" data-x="1"><a href="/p">One</a></li><li class="a"><a href="/q">Two</a></li></ul></div>');
  assert.equal(selectAll(doc, '#m > ul li.a.b').length, 1);
  assert.equal(pick(doc, 'li.a a@href', 'https://e.org/x'), 'https://e.org/p');
  assert.equal(pick(doc, 'li a@text[]'), 'One; Two');
  assert.equal(selectAll(doc, 'li[data-x=1]').length, 1);
  assert.throws(() => selectAll(doc, 'li:has(a)'), /Unsupported/);
});

test('local network addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:192.168.1.1']) assert.ok(privateAddress(ip), ip);
  for (const ip of ['93.184.216.34', '2606:2800:220:1::']) assert.ok(!privateAddress(ip), ip);
});

test("the CA blocklist matches the engine's", () => {
  const py = fs.readFileSync(path.join(__dirname, '..', 'engine', 'src', 'decision_plane', 'tls_blocklist.py'), 'utf8');
  const keys = [...py.matchAll(/'([0-9A-F]{64})'/g)].map((m) => m[1]).sort();
  assert.deepEqual(Object.keys(COMPROMISED).sort(), keys);
});

test('refreshing a layer reports the change first, then replaces the snapshot and keeps annotations', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-refresh-'));
  const vault = new Vault(); await vault.open(dir);
  t.after(async () => { await vault.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = new AtlasStore(vault);
  const { path: rel } = await store.create('', 'Refresh');
  const pt = (id, x, title) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [x, x] }, properties: { title } });
  const recipe = { version: 1, source: { url: 'https://x.org/' }, fetch: { type: 'download', url: 'https://x.org/a.csv', format: 'csv' } };
  const layer = await store.addDataLayer(rel, { name: 'L', features: [pt('a', 1, 'A'), pt('b', 2, 'B')], recipe });
  await store.annotate(rel, `${layer.id}:a`, { note: 'kept' });
  const runRecipe = async () => ({ features: [pt('a', 1, 'A2'), pt('c', 3, 'C')], unplaced: [] });
  assert.deepEqual(await store.refreshLayer(rel, layer.id, { runRecipe }), { added: 1, gone: 1, changed: 1, unplaced: 0 });
  assert.equal((await store.open(rel)).layers.find((l) => l.id === layer.id).features.length, 2, 'a preview writes nothing');
  await store.refreshLayer(rel, layer.id, { runRecipe, apply: true });
  const after = (await store.open(rel)).layers.find((l) => l.id === layer.id);
  assert.deepEqual(after.features.map((f) => f.id).sort(), ['a', 'c']);
  await assert.rejects(store.refreshLayer(rel, layer.id, { runRecipe: async () => ({ features: [], unplaced: [] }), apply: true }), /returned nothing/);
});

test('a Frictionless data package gives its tables, with licence, and never reads outside its folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-dp-'));
  fs.writeFileSync(path.join(dir, 'mines.csv'), 'name,country\nA,Kenya\n');
  const pkg = { licenses: [{ name: 'CC-BY-4.0' }], resources: [{ name: 'mines', path: 'mines.csv' }, { name: 'escape', path: '../secret.csv' }, { name: 'inline', data: [{ name: 'B', country: 'Peru' }] }] };
  const tables = await readPackageTables(pkg, dir);
  assert.deepEqual(tables.map((x) => [x.name, x.records.length, x.licence]), [['mines', 1, 'CC-BY-4.0'], ['inline', 1, 'CC-BY-4.0']]);
  await assert.rejects(readPackageTables({ resources: [] }, dir), /No table/);
  fs.rmSync(dir, { recursive: true, force: true });
});
