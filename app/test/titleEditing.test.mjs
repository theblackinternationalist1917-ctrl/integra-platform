import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { titleHeading, titleSlot, relink } from '../src/renderer/js/inlineTitle.js';
import { cleanLayout } from '../src/renderer/js/textLayout.js';

test('the editable title replaces only a matching leading H1, after properties', () => {
  const doc = '---\nauthor: Sam\n---\n\n# My note ##\n\nBody';
  const field = titleSlot(() => 'Notes/My note.md');
  const state = EditorState.create({ doc, extensions: field });
  const ranges = [];
  state.field(field).between(0, doc.length, (from, to) => ranges.push(doc.slice(from, to)));
  assert.deepEqual(ranges, ['# My note ##']);
  assert.equal(titleHeading(state.doc, 'Unrelated.md'), -1);
});

test('the filename title stays before the document when typing at offset zero', () => {
  const field = titleSlot(() => 'Filename.md');
  let state = EditorState.create({ doc: 'Body', extensions: field });
  state = state.update({ changes: { from: 0, insert: 'First line\n' } }).state;
  assert.equal(state.field(field).iter().from, 0);
});

test('reading leaves the source heading available for normal rendering and PDF bookmarks', () => {
  const field = titleSlot(() => 'Title.md', () => true);
  const state = EditorState.create({ doc: '# Title\n\nBody', extensions: field });
  assert.equal(state.field(field).size, 0);
});

test('text layout defaults to left aligned prose and preserves independent title settings', () => {
  assert.deepEqual(cleanLayout(null), { wrap: 'fill', align: 'left', size: 'normal' });
  assert.deepEqual(cleanLayout(null, 'title'), { wrap: 'fill', align: 'center', size: 'normal' });
  assert.deepEqual(cleanLayout({ wrap: 'pretty', align: 'right', size: 'large' }),
    { wrap: 'fill', align: 'right', size: 'large' });
  assert.equal(cleanLayout({ size: '99px' }).size, 'normal');
});

test('renaming to a name containing dollar signs preserves the literal name in links', () => {
  assert.equal(relink('[[Old]] [[Old|Alias]]', 'Old', 'Cost $&'), '[[Cost $&]] [[Cost $&|Alias]]');
});
