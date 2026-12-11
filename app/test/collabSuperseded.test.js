'use strict';
/* When a sync overtakes a person's own text, the shared vault says so, with the text from before, so the edit
 * history can keep it (collab/supersede.js, history.js `superseded`). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const supersede = require('../src/main/collab/supersede');

test('supersede.note announces readable text and ignores everything else', () => {
  const seen = [];
  const shared = { emit: (name, event) => seen.push([name, event]) };
  supersede.note(shared, 'A.md', 'mine', 'theirs', 'merged');
  supersede.note(shared, 'A.md', Buffer.from('bytes'), null, 'aside');
  supersede.note(shared, 'A.md', 'same', 'same', 'merged');
  supersede.note(shared, 'image.png', 'text', 'x', 'merged');
  supersede.note(shared, 'A.md', Buffer.from([0, 1, 2]), null, 'aside');
  supersede.note(shared, 'A.md', '', 'x', 'merged');
  assert.deepEqual(seen.map(([name, e]) => [name, e.relPath, e.local, e.current, e.why]),
    [['superseded', 'A.md', 'mine', 'theirs', 'merged'], ['superseded', 'A.md', 'bytes', '', 'aside']]);
});
