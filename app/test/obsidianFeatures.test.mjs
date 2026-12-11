/*
 * The Obsidian-parity features' pure logic: link targets, tables, maths, comments, callouts,
 * embeds, renaming and numbered lists. Rendering is checked in the running app; these pin
 * the rules each renderer relies on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { parseTarget, findNote, lineOf } from '../src/renderer/js/wikilinks.js';
import { splitRow } from '../src/renderer/js/tables.js';
import { formulas } from '../src/renderer/js/math.js';
import { commentRanges } from '../src/renderer/js/comments.js';
import { calloutsIn, groupOf } from '../src/renderer/js/callouts.js';
import { excerpt } from '../src/renderer/js/embeds.js';
import { relink } from '../src/renderer/js/inlineTitle.js';
import { toggleNumbered, toggleBullet } from '../src/renderer/js/markdownCommands.js';

const stateOf = (doc, selection) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })], selection });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state;
};

test('link targets: note, heading, nested heading, block, and this note', () => {
  assert.deepEqual(parseTarget('Note'), { name: 'Note', heading: null, block: null });
  assert.deepEqual(parseTarget('Note#Part#Sub'), { name: 'Note', heading: 'Sub', block: null });
  assert.deepEqual(parseTarget('Note#^quote-1'), { name: 'Note', heading: null, block: 'quote-1' });
  assert.deepEqual(parseTarget('#Tables'), { name: '', heading: 'Tables', block: null });
});

test('notes resolve by path, then by title anywhere', () => {
  const files = [{ path: 'a/Plan.md' }, { path: 'b/Other.md' }];
  assert.equal(findNote('b/Other', files).path, 'b/Other.md');
  assert.equal(findNote('plan', files).path, 'a/Plan.md');
  assert.equal(findNote('Missing', files), null);
});

test('headings match loosely; block ids by their line', () => {
  const text = '# One\n\n## Two: the sequel!\n\nA line ^b-1\n';
  assert.equal(lineOf(text, { heading: 'two the sequel' }), 3);
  assert.equal(lineOf(text, { block: 'b-1' }), 5);
  assert.equal(lineOf(text, { heading: 'nope' }), null);
});

test('table rows split on pipes, not escaped ones or ones in code', () => {
  const cells = splitRow('| a | `x|y` | b \\| c |', 10);
  assert.deepEqual(cells.map((c) => c.text), ['a', '`x|y`', 'b | c']);
  assert.equal(cells[0].from, 12);
});

test('maths: inline and display, prices left alone, code left alone', () => {
  const doc = 'Pay $5 and $10.\n\nInline $x^2$ here.\n\n$$\n\\int x\n$$\n\n`$not$`';
  const found = formulas(stateOf(doc));
  assert.deepEqual(found.map((f) => [f.tex, f.display]), [['x^2', false], ['\\int x', true]]);
});

test('comments are found, except inside code', () => {
  const doc = 'Keep %%drop%% this.\n\n`%%code%%`\n\n%%\nblock\n%%';
  assert.deepEqual(commentRanges(stateOf(doc)).map((r) => doc.slice(r.from, r.to)), ['%%drop%%', '%%\nblock\n%%']);
});

test('callouts: type, fold marker, title, and aliases to groups', () => {
  const doc = '> [!faq]- Why?\n> Because.\n\n> plain quote';
  const found = calloutsIn(stateOf(doc), [{ from: 0, to: doc.length }]);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].type, found[0].fold, found[0].title], ['faq', '-', 'Why?']);
  assert.equal(groupOf('faq'), 'question');
  assert.equal(groupOf('CAUTION'), 'warning');
  assert.equal(groupOf('unknown'), 'note');
});

test('embeds take the whole note, a heading section, or one block', () => {
  const text = '---\ntags: [x]\n---\n# A\nintro\n## B\nb text ^id\n## C\nc text';
  assert.deepEqual(excerpt(text, {}), ['# A', 'intro', '## B', 'b text ^id', '## C', 'c text']);
  assert.deepEqual(excerpt(text, { heading: 'b' }), ['## B', 'b text ^id']);
  assert.deepEqual(excerpt(text, { block: 'id' }), ['b text']);
});

test('renaming relinks plain, labelled, anchored and embedded links only', () => {
  const text = '[[Old]] [[old|label]] [[Old#Part]] ![[Old]] [[Older]]';
  assert.equal(relink(text, 'Old', 'New'), '[[New]] [[New|label]] [[New#Part]] ![[New]] [[Older]]');
});

test('numbered lists count the selection and replace bullets; bullets replace numbers', () => {
  let state = EditorState.create({ doc: '- a\nb\n- c', selection: { anchor: 0, head: 9 } });
  const view = { get state() { return state; }, dispatch(tr) { state = tr.state; } };
  toggleNumbered(view);
  assert.equal(state.doc.toString(), '1. a\n2. b\n3. c');
  toggleNumbered(view);
  assert.equal(state.doc.toString(), 'a\nb\nc');
  state = EditorState.create({ doc: '1. a\n2. b', selection: { anchor: 0, head: 9 } });
  toggleBullet(view);
  assert.equal(state.doc.toString(), '- a\n- b');
});
