'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { namespace } = require('../src/main/collab/namespace');
const { cleanPath, pathKey } = require('../src/main/collab/paths');
const id = n => String(n).padStart(32, '0');
const entries = paths => paths.map((path, n) => [id(n), { path, kind: 'text' }]);
function representable(tree) {
  const leaves = new Set([...tree.files.values()].map(pathKey));
  assert.equal(leaves.size, tree.files.size);
  for (const rel of tree.files.values()) {
    assert.ok(cleanPath(rel)); assert.ok(!tree.directories.has(pathKey(rel)));
    const parts = rel.split('/'); parts.pop();
    while (parts.length) { assert.ok(!leaves.has(pathKey(parts.join('/')))); parts.pop(); }
  }
}
test('file/directory prefixes and explicit empty folders produce deterministic distinct leaves', () => {
  const files = entries(['Conflict.md', 'Conflict.md/Sub.md', 'Conflict.md/Sub.md/Deep.md', 'Empty.pdf', 'Conflict (2).md']);
  const first = namespace(files, ['Empty.pdf']), reversed = namespace([...files].reverse(), ['Empty.pdf']);
  assert.deepEqual([...first.files], [...reversed.files]); representable(first);
  assert.equal(first.files.get(id(0)), 'Conflict (3).md');
  assert.equal(first.files.get(id(1)), 'Conflict.md/Sub (2).md');
  assert.equal(first.files.get(id(3)), 'Empty (2).pdf');
});
test('directory reservations include case and normalization equivalents without conflating leaf identities', () => {
  const tree = namespace(entries(['Café.md', 'CAFE\u0301.md/Child.md', 'Note.md', 'note.md']), []);
  representable(tree); assert.equal(tree.files.size, 4);
  assert.equal(tree.conflicts.size, 3);
});
test('generated conflict names remain valid at component and total path limits', () => {
  const leaf = `${'漢'.repeat(80)}.md`, tree = namespace(entries([leaf, `${leaf}/Child.md`]));
  representable(tree);
  assert.ok(Buffer.byteLength(tree.files.get(id(0))) <= 255);
  const long = `${'a'.repeat(250)}.md`, duplicate = namespace(entries([long, long]));
  representable(duplicate); assert.ok(duplicate.files.get(id(1)).length <= 255);
});

test('a collision at the total path limit uses a bounded recovery location with the same identity', () => {
  const parent = [254, 254, 254, 254].map(n => 'x'.repeat(n)).join('/');
  const original = `${parent}/${'a'.repeat(1020 - parent.length)}.md`;
  assert.equal(original.length, 1024);
  const tree = namespace(entries([original, original])); representable(tree);
  assert.equal(tree.files.get(id(0)), original); assert.match(tree.files.get(id(1)), /^Shared (?:files|conflicts)\//);
});
