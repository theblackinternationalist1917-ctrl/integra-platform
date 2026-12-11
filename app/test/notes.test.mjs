import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutMedia } from '../src/renderer/js/notes.js';

test('images are hidden wherever they are, with the media folder and image-only folders', () => {
  const tree = [
    { kind: 'dir', path: 'media', children: [{ kind: 'file', path: 'media/a.png' }] },
    { kind: 'dir', path: 'covers', children: [{ kind: 'file', path: 'covers/b.JPG' }] },
    { kind: 'dir', path: 'empty', children: [] },
    { kind: 'dir', path: 'notes', children: [{ kind: 'file', path: 'notes/n.md' }, { kind: 'file', path: 'notes/c.webp' }] },
    { kind: 'file', path: 'cover.png' },
    { kind: 'file', path: 'Note.md' },
  ];
  assert.deepEqual(withoutMedia(tree, 'media').map((n) => [n.path, n.children?.map((c) => c.path)]), [
    ['empty', []], ['notes', ['notes/n.md']], ['Note.md', undefined],
  ]);
});
