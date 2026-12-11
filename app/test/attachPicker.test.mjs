import test from 'node:test';
import assert from 'node:assert/strict';
import { attachable, choices } from '../src/renderer/js/attachPicker.js';
import { withAttachments } from '../src/renderer/js/assistantAttach.js';

const TREE = [
  { kind: 'dir', path: 'Sources', children: [
    { kind: 'file', path: 'Sources/Kollontai 1921.md', mtimeMs: 1 },
    { kind: 'file', path: 'Sources/scan.pdf', mtimeMs: 9 },
  ] },
  { kind: 'file', path: 'Welcome.md', mtimeMs: 5 },
];

test('notes, PDFs and folders can be attached', () => {
  assert.deepEqual(attachable(TREE).map((i) => [i.path, i.folder]),
    [['Sources', true], ['Sources/Kollontai 1921.md', false], ['Sources/scan.pdf', false], ['Welcome.md', false]]);
});

test('with nothing typed, recent notes come first, then folders; typing searches names and folders', () => {
  const items = attachable(TREE);
  assert.deepEqual(choices(items, '').map((i) => i.path), ['Sources/scan.pdf', 'Welcome.md', 'Sources/Kollontai 1921.md', 'Sources']);
  assert.equal(choices(items, 'kollon')[0].path, 'Sources/Kollontai 1921.md');
  assert.ok(choices(items, 'sourc').some((i) => i.path === 'Sources' && i.folder));
  assert.deepEqual(choices(items, 'zzz'), []);
});

test('the request names notes to read and folders to list, then the question', () => {
  assert.equal(withAttachments('Compare them', [{ path: 'Welcome.md', folder: false }, { path: 'Sources', folder: true }]),
    'Attached notes — read each of these with read_note before answering:\n- Welcome.md\n\n' +
    'Attached folders — list their notes with list_notes (pattern "<folder>/**") and read the ones the question needs:\n- Sources/\n\n' +
    'Compare them');
  assert.equal(withAttachments('Hi', []), 'Hi');
});
