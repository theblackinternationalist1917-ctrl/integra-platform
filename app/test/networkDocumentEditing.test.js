'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { editDocument } = require('../src/main/networks/editDocument');
const { validProfile } = require('../src/main/collab/network');
const profile = { version: 1, name: 'Network', about: 'Overview', contributors: [], revision: 0 };
test('network covers are optional, bounded raster images; old profiles remain valid', () => {
  assert.ok(validProfile(profile));
  assert.ok(validProfile({ ...profile, cover: 'data:image/png;base64,aGVsbG8=' }));
  assert.ok(validProfile({ ...profile, cover: '' }));
  for (const cover of ['https://example.com/image.jpg', 'data:image/svg+xml;base64,aGVsbG8=', 'data:image/png;base64,'+'A'.repeat(2*1024*1024)]) assert.equal(validProfile({ ...profile, cover }), false);
});
test('editing a published text file preserves sibling assets and description', async () => {
  const old = { kind: 'work', title: 'Report', body: 'Description', revision: 2, files: [{ path: 'Report.md', base64: 'b2xk' }, { path: 'image.png', base64: 'aW1hZ2U=' }] };
  let saved;
  const api = { resource: async () => old, save: async (network, value) => { assert.equal(network, 'network'); saved=value; return 'resource'; } };
  assert.equal(await editDocument(api, 'network', { id:'resource', revision:2, path:'Report.md', title:'Report', content:'# New report' }), 'resource');
  assert.equal(saved.body,'Description'); assert.deepEqual(saved.files[1],old.files[1]);
  assert.equal(Buffer.from(saved.files[0].base64,'base64').toString(),'# New report');
  await assert.rejects(editDocument(api,'network',{id:'resource',revision:1,path:'Report.md',content:'stale'}), /changed/);
  await assert.rejects(editDocument(api,'network',{id:'resource',revision:2,path:'other.md',content:'wrong'}), /existing/);
});

test('editing reads the entire text document rather than a truncated gallery preview', async () => {
  const text = '# Report\n' + 'evidence '.repeat(40000);
  const api = { resource: async () => ({ kind:'work', files:[{path:'Report.md',base64:Buffer.from(text).toString('base64')}] }) };
  const { readDocument } = require('../src/main/networks/editDocument');
  const result = await readDocument(api, 'network','resource','Report.md');
  assert.equal(result.text,text);
  await assert.rejects(readDocument(api,'network','resource','other.md'),/existing/);
});
