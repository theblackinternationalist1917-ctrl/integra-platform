import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { findNote, parseTarget, lineOf } from '../src/renderer/js/wikilinks.js';
import { flatten } from '../src/renderer/js/notes.js';
const require = createRequire(import.meta.url);
const { VaultDocs } = require('../src/main/collab/docs');
const { annotateTree } = require('../src/main/collab/linkAliases');

test('legacy links resolve migrated file identities, including headings, blocks and binary targets', () => {
  const docs = new VaultDocs({ store: null, vaultId: '' });
  try {
    const old = ['CON.md', `${'漢'.repeat(100)}.md`, 'What?.pdf'];
    for (let n = 0; n < old.length; n++) docs.files.set(String(n).padStart(32, '0'), { path: old[n], kind: n === 2 ? 'blob' : 'text' });
    const tree = [...docs.layout()].map(([, path]) => ({ path, kind: 'file', editable: path.endsWith('.md') }));
    const files = flatten(annotateTree(tree, docs), [], true);
    for (let n = 0; n < old.length; n++) {
      const hit = findNote(old[n], files); assert.ok(hit); assert.notEqual(hit.path, old[n]);
      assert.equal(hit.originalPath, old[n]);
    }
    const target = parseTarget('CON#Heading'); assert.equal(findNote(target.name, files).originalPath, 'CON.md');
    assert.equal(lineOf('# Heading\ntext ^block', target), 1);
    assert.equal(lineOf('# Heading\ntext ^block', parseTarget('CON#^block')), 2);
    assert.equal(tree.some(f => f.originalPath), false);
  } finally { docs.index.destroy(); }
});

test('relative Markdown links use the migrated source identity and original folder, with duplicate target titles', () => {
  const files = [{ path: 'Safe/Source.md', originalPath: 'CON/Source.md' },
    { path: 'Recovered/Target.md', originalPath: 'CON/Target.md' }, { path: 'Safe/Target.md' }];
  assert.equal(findNote('Safe/Target.md', files, { from: 'Safe/Source.md', link: 'Target.md' }).path, 'Recovered/Target.md');
  assert.equal(findNote('Safe/Target.md', files, { from: 'Safe/Source.md', link: './Target%2Emd' }).originalPath, 'CON/Target.md');
});

test('exact case and normalization aliases distinguish native Linux sources and ambiguous aliases do not guess', () => {
  const files = [{ path: 'A.md' }, { path: 'a (2).md', originalPath: 'a.md' },
    { path: 'Café.md' }, { path: 'Café (2).md', originalPath: 'Cafe\u0301.md' }];
  assert.equal(findNote('A', files).path, 'A.md');
  assert.equal(findNote('a', files).path, 'a (2).md');
  assert.equal(findNote('Cafe\u0301', files).path, 'Café (2).md');
  assert.equal(findNote('Old', [{ path: 'One.md', originalPath: 'Old.md' }, { path: 'Two.md', originalPath: 'Old.md' }]), null);
  assert.equal(findNote('Old', [{ path: 'Old.md' }, { path: 'New.md', originalPath: 'Old.md' }]).path, 'Old.md');
});
