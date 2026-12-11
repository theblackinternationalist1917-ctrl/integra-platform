'use strict';
/* A vault's pinboard (src/main/pinboard.js): own pins with names, in nested groups, moved and reordered. */
const test = require('node:test');
const assert = require('node:assert/strict');
const board = require('../src/main/pinboard');

const empty = () => board.readBoard({});
const apply = (b, ...ops) => ops.reduce((acc, op) => board.edit(acc, op).board, b);
/** The board as one line: groups as `Name[ … ]`, pins by path (`=title` when named), `-` when folded. */
const shape = (own) => own.map((n) => (n.group ? `${n.name}${n.open ? '' : '-'}[${shape(n.items)}]` : n.title ? `${n.path}=${n.title}` : n.path)).join(' ');

test('a pin can be named, and the name cleared back to the note’s own', () => {
  let b = apply(empty(), { op: 'pin', path: 'a.md', on: true });
  b = apply(b, { op: 'title', path: 'a.md', title: '  Today’s\n list ' });
  assert.equal(shape(b.own), 'a.md=Today’s list');
  assert.equal(shape(apply(b, { op: 'title', path: 'a.md', title: '' }).own), 'a.md');
  assert.throws(() => board.edit(b, { op: 'title', path: 'missing.md', title: 'x' }), /not pinned/);
});

test('groups: made around a pin, nested, renamed, folded, moved into and out of, and taken apart', () => {
  let b = apply(empty(), { op: 'pin', path: 'a.md', on: true }, { op: 'pin', path: 'b.md', on: true }, { op: 'pin', path: 'c.md', on: true });
  assert.equal(shape(b.own), 'c.md b.md a.md');
  let r = board.edit(b, { op: 'newGroup', path: 'b.md', name: 'Work' });
  const work = r.made;
  b = r.board;
  assert.equal(shape(b.own), 'c.md Work[b.md] a.md', 'the group takes the pin’s place');
  r = board.edit(b, { op: 'newGroup', group: work, name: 'Q3' });
  const q3 = r.made;
  b = apply(r.board, { op: 'move', path: 'a.md', into: q3 }, { op: 'renameGroup', group: work, name: 'Office' });
  assert.equal(shape(b.own), 'c.md Office[Q3[a.md] b.md]');
  b = apply(b, { op: 'move', path: 'c.md', before: { path: 'b.md' } }, { op: 'open', group: q3, open: false });
  assert.equal(shape(b.own), 'Office[Q3-[a.md] c.md b.md]');
  assert.throws(() => board.edit(b, { op: 'move', group: work, into: q3 }), /inside itself/);
  b = apply(b, { op: 'move', group: q3 }, { op: 'ungroup', group: work });
  assert.equal(shape(b.own), 'Q3-[a.md] c.md b.md', 'to the top; the group’s contents take its place');
  // Unpinning from inside a group, and pinning again: at the top of the board.
  b = apply(b, { op: 'pin', path: 'a.md', on: false }, { op: 'pin', path: 'a.md', on: true });
  assert.equal(shape(b.own), 'a.md Q3-[] c.md b.md');
  assert.deepEqual(board.ownPaths(b.own), ['a.md', 'c.md', 'b.md']);
});

test('groups nest at most six deep, however they get there', () => {
  let b = apply(empty(), { op: 'pin', path: 'a.md', on: true });
  const ids = [];
  let r = board.edit(b, { op: 'newGroup', path: 'a.md', name: 'G0' });
  ids.push(r.made); b = r.board;
  for (let i = 1; i < board.MAX_DEPTH; i += 1) { r = board.edit(b, { op: 'newGroup', group: ids.at(-1), name: `G${i}` }); ids.push(r.made); b = r.board; }
  assert.throws(() => board.edit(b, { op: 'newGroup', group: ids.at(-1), name: 'too deep' }), /six deep/);
  // A second chain of two cannot go under the fifth level.
  b = apply(b, { op: 'pin', path: 'z.md', on: true });
  r = board.edit(b, { op: 'newGroup', path: 'z.md', name: 'Z' }); b = r.board;
  b = apply(b, { op: 'newGroup', group: r.made, name: 'Z1' });
  assert.throws(() => board.edit(b, { op: 'move', group: r.made, into: ids[4] }), /six deep/);
  // And a board edited on disk past that is cut back as it is read.
  const deep = { own: [{ group: 'a'.repeat(12), name: 'x', items: [] }] };
  let at = deep.own[0];
  for (let i = 0; i < 10; i += 1) { const g = { group: String(i).repeat(12).slice(0, 12).padEnd(12, 'b'), name: `x${i}`, items: [] }; at.items.push(g); at = g; }
  let depth = 0;
  for (let n = board.readBoard(deep).own[0]; n; n = n.items[0]) depth += 1;
  assert.equal(depth, board.MAX_DEPTH);
});

test('anything edited on disk is rebuilt field by field', () => {
  const b = board.readBoard({ own: [{ path: '../escape.md' }, { path: 'a.md', title: 7 }, { path: 'a.md' }, { group: 'nothex', items: [] }, 'junk'], general: ['g.md', 'g.md', '/abs.md'], generalName: 'x'.repeat(500) });
  assert.deepEqual(b.own, [{ path: 'a.md', title: '' }]);
  assert.deepEqual(b.general, ['g.md']);
  assert.equal(b.generalName.length, board.NAME);
});

test('a pin goes where pins last went: a chosen group, a group just made, a move — the top once that group is gone', () => {
  let b = apply(empty(), { op: 'pin', path: 'a.md', on: true });
  assert.equal(b.lastGroup, '');
  let r = board.edit(b, { op: 'newGroup', path: 'a.md', name: 'Work' });
  const work = r.made;
  b = r.board;
  assert.equal(b.lastGroup, work, 'making a group around a pin is putting a pin in it');
  b = apply(b, { op: 'pin', path: 'b.md', on: true, into: 'recent' });
  assert.equal(shape(b.own), 'Work[b.md a.md]');
  b = apply(b, { op: 'pin', path: 'c.md', on: true, into: null });
  assert.equal(b.lastGroup, '', 'pinning to the top is a choice too');
  b = apply(b, { op: 'pin', path: 'd.md', on: true, into: 'recent' }, { op: 'open', group: work, open: false }, { op: 'move', path: 'd.md', into: work });
  assert.equal(b.lastGroup, work);
  assert.equal(shape(b.own), 'c.md Work[d.md b.md a.md]', 'a group a pin goes into opens, to show it');
  assert.throws(() => board.edit(b, { op: 'pin', path: 'e.md', on: true, into: 'f'.repeat(12) }), /gone/);
  b = apply(b, { op: 'ungroup', group: work }, { op: 'pin', path: 'e.md', on: true, into: 'recent' });
  assert.equal(shape(b.own), 'e.md c.md d.md b.md a.md');
  assert.equal(board.readBoard({ ...b, lastGroup: 'a'.repeat(12) }).lastGroup, '', 'a remembered group that is gone is forgotten');
});
