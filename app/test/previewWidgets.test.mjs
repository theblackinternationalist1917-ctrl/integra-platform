/*
 * Resolving an image link to a vault-relative path.
 *
 * This is the half of attachment handling that runs in the renderer, and it has to agree
 * exactly with `media.js` in the main process — one writes `../media/x.png` into a note, the
 * other has to turn that back into `media/x.png` to ask for the file. A disagreement shows
 * up as an image that is written correctly and then cannot be displayed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFrom } from '../src/renderer/js/previewWidgets.js';

test('a link in a root note is already vault-relative', () => {
  assert.equal(resolveFrom('note.md', 'media/abc.png'), 'media/abc.png');
});

test('`../` climbs out of the note\'s folder', () => {
  assert.equal(resolveFrom('meetings/weekly.md', '../media/abc.png'), 'media/abc.png');
  assert.equal(resolveFrom('a/b/c.md', '../../media/abc.png'), 'media/abc.png');
});

test('a link without `../` stays inside the note\'s folder', () => {
  // This is the case that is broken everywhere else if the writer gets it wrong, so the
  // reader has to be literal about it rather than helpfully guessing.
  assert.equal(resolveFrom('meetings/weekly.md', 'media/abc.png'), 'meetings/media/abc.png');
});

test('`./` is not a folder', () => {
  assert.equal(resolveFrom('note.md', './media/abc.png'), 'media/abc.png');
});

test('percent-encoding is undone', () => {
  assert.equal(resolveFrom('note.md', 'media/a%20b.png'), 'media/a b.png');
});

test('a stray percent is taken as written rather than throwing', () => {
  assert.equal(resolveFrom('note.md', 'media/100%.png'), 'media/100%.png');
});

test('anything with a scheme is remote and is not resolved', () => {
  // Returning null is what makes the widget refuse to load it — opening a note must not
  // tell whoever wrote it that you did.
  for (const link of [
    'https://example.com/a.png',
    'http://example.com/a.png',
    'data:image/png;base64,AAAA',
    'file:///etc/passwd',
  ]) {
    assert.equal(resolveFrom('note.md', link), null, link);
  }
});

test('climbing above the vault root stays inside it', () => {
  // `..` past the root pops nothing, so the escape flattens into an ordinary vault-relative
  // path that simply does not exist. It is not refused here and does not need to be: the
  // main process resolves every request through the vault boundary, and a path that stays
  // inside the vault can only ever 404.
  assert.equal(resolveFrom('note.md', '../../../etc/passwd'), 'etc/passwd');
});

test('an empty link resolves to nothing rather than to the vault root', () => {
  assert.equal(resolveFrom('note.md', ''), null);
});
