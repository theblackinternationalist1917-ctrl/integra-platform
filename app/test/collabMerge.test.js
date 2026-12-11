'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const { mergeInto, mergeStrings, opsBetween, applyToString } = require('../src/main/collab/textMerge');

const ytext = (content) => { const doc = new Y.Doc(); const t = doc.getText('body'); t.insert(0, content); return t; };

test('a disk edit applies directly when nothing else changed', () => {
  const t = ytext('one two three');
  assert.equal(mergeInto(t, 'one two three', 'one 2 three', 'disk'), 'one 2 three');
});

test('an outside edit and a collaborator edit in different places both survive', () => {
  const base = 'Intro.\n\nMiddle paragraph.\n\nEnd.\n';
  const t = ytext(base);
  t.insert(0, 'Typed by Sam. ');                                // a collaborator, at the top
  const disk = base.replace('End.', 'End, edited by the assistant.'); // the assistant, at the end
  const merged = mergeInto(t, base, disk, 'disk');
  assert.equal(merged, 'Typed by Sam. Intro.\n\nMiddle paragraph.\n\nEnd, edited by the assistant.\n');
});

test('an outside deletion around a collaborator insertion keeps the insertion', () => {
  const base = 'keep DELETE-ME keep';
  const t = ytext(base);
  t.insert(9, '[sam]');                                         // inside the region about to go
  const merged = mergeInto(t, base, 'keep  keep', 'disk');
  assert.equal(merged, 'keep [sam] keep');
});

test('both inserting at one spot keeps both, members first', () => {
  assert.equal(mergeStrings('ab', 'aXb', 'aYb'), 'aXYb');
});

test('CRLF and astral characters come back byte for byte', () => {
  const base = 'line one\r\nline two 😀\r\n';
  const theirs = 'line one\r\nline 2 😀🎉\r\n';
  assert.equal(applyToString(base, opsBetween(base, theirs)), theirs);
  const t = ytext(base);
  t.insert(0, '> ');
  assert.equal(mergeInto(t, base, theirs, 'disk'), '> line one\r\nline 2 😀🎉\r\n');
});

test('random edits on both sides always merge to text containing each side\'s insertions', () => {
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const edit = (s, tag) => { const at = rand(s.length + 1); const cut = rand(4); return s.slice(0, at) + tag + s.slice(Math.min(s.length, at + cut)); };
  for (let i = 0; i < 300; i += 1) {
    const base = 'the quick brown fox jumps over the lazy dog'.slice(rand(10));
    const mine = edit(base, '<M>'), theirs = edit(base, '<T>');
    const merged = mergeStrings(base, mine, theirs);
    assert.ok(merged.includes('<M>') && merged.includes('<T>'), `${base} | ${mine} | ${theirs} -> ${merged}`);
  }
});
