/* The explorer's text helpers: what a card says about a note and a file. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainExcerpt, bytes, typeOf, displayName, kindLabel, when } from '../src/renderer/js/explorerItems.js';

test('a card excerpt is the prose, without the syntax a reader never sees', () => {
  const note = '---\ntags: [x]\n---\n# Title\n\n> [!note] Heads up\n> Body with **bold** and a [[Link#Part]].\n\n'
    + '```mermaid\nflowchart LR\n```\n\n- [ ] a task\n- a point[^1] ^id\n\n%%hidden%%\n\n[^1]: The note.\n';
  assert.equal(plainExcerpt(note), 'Heads up Body with bold and a Link › Part. a task a point');
});

test('sizes, kinds and names read the way Finder writes them', () => {
  assert.equal(bytes(512), '512 B');
  assert.equal(bytes(2048), '2.0 KB');
  assert.equal(bytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(typeOf({ kind: 'file', name: 'A.md', path: 'A.md' }), 'note');
  assert.equal(typeOf({ kind: 'file', name: 'x.pdf', path: 'x.pdf' }), 'pdf');
  assert.equal(displayName({ kind: 'file', name: 'On the party form.md', path: 'On the party form.md' }), 'On the party form');
  assert.equal(kindLabel({ kind: 'file', name: 'a.docx', path: 'a.docx', ext: '.docx' }), 'DOCX file');
});

test('file dates retain their locale formatting', () => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  const older = new Date(now.getFullYear() - 1, 5, 12, 12);
  const time = (date) => date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  assert.equal(when(today.getTime()), `Today ${time(today)}`);
  assert.equal(when(yesterday.getTime()), `Yesterday ${time(yesterday)}`);
  assert.equal(when(older.getTime()), older.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
  assert.equal(when('invalid'), 'Invalid Date');
});

test('line diffs mark what went and what came, with context and gaps', async () => {
  const { diffLines, hunks } = await import('../src/renderer/js/diff.js');
  const d = diffLines('a\nb\nc\nd\ne\nf\ng', 'a\nb\nC\nd\ne\nf\ng\nh');
  assert.deepEqual(d.filter((l) => l.type !== 'same').map((l) => `${l.type}:${l.text}`), ['del:c', 'add:C', 'add:h']);
  const h = hunks(d, 1);
  assert.deepEqual(h.map((l) => l.type), ['gap', 'same', 'del', 'add', 'same', 'gap', 'same', 'add']);
});
