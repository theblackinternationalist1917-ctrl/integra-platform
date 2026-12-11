'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { VaultIndex } = require('../src/main/vaultIndex');
const { VaultDocs } = require('../src/main/collab/docs');
const { noteResolver } = require('../src/main/collab/linkAliases');
const { linksIn } = require('../src/main/vaultLinks');

test('migration backlinks follow exact original identities without mixing case variants or fenced examples', async () => {
  const docs = new VaultDocs({ store: null, vaultId: '' });
  try {
    docs.files.set('ab'.repeat(16), { path: 'Safe.md', originalPath: 'CON.md', kind: 'text' });
    docs.files.set('cd'.repeat(16), { path: 'a (2).md', originalPath: 'a.md', kind: 'text' });
    const index = new VaultIndex({ vault: {} }); index.build = async () => {};
    index.listed = new Set(['Safe.md', 'A.md', 'a (2).md', 'Source.md']);
    index.files = new Map([
      ['Safe.md', { links: linksIn('[[CON]]') }],
      ['Source.md', { links: linksIn('[[CON#Heading|label]]\n[[a]]\n[[A]]\n```\n[[CON]]\n```') }],
    ]);
    let rows = await index.backlinks('Safe.md', noteResolver(docs));
    assert.equal(rows.length, 1); assert.equal(rows[0].path, 'Source.md');
    assert.deepEqual(rows[0].mentions.map(hit => [hit.line, hit.alias]), [[1, 'label']]);
    rows = await index.backlinks('a (2).md', noteResolver(docs));
    assert.deepEqual(rows[0].mentions.map(hit => hit.line), [2]);
    rows = await index.backlinks('A.md', noteResolver(docs));
    assert.deepEqual(rows[0].mentions.map(hit => hit.line), [3]);
    docs.files.set('ef'.repeat(16), { path: 'Other.md', originalPath: 'CON.md', kind: 'text' });
    index.listed.add('Other.md');
    assert.deepEqual(await index.backlinks('Safe.md', noteResolver(docs)), []);
    // A new real file at the old name owns that name, rather than the alias.
    index.listed.add('CON.md');
    assert.deepEqual(await index.backlinks('Safe.md', noteResolver(docs)), []);
  } finally { docs.index.destroy(); }
});
