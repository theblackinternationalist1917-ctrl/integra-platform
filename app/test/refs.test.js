'use strict';
const test = require('node:test');
const { before, after } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseRef, refUri } = require('../src/main/refs/parse');
const registry = require('../src/main/refs/registry');
const { plansResolver } = require('../src/main/refs/plans');
const { coursesResolver } = require('../src/main/refs/courses');
const { quickNotesResolver } = require('../src/main/refs/quicknotes');
const { filesResolver } = require('../src/main/refs/files');
const { webResolver } = require('../src/main/refs/web');
const { asRef } = require('../src/main/refsIpc');
const resolve = (list) => registry.resolve(list.map(asRef));
const open = (ref) => registry.open(asRef(ref));

const plan = { id: 'ab12cd', title: 'Launch plan', summary: 'Ship it.\nMore', children: [{ id: 'c12a', title: 'Venue booked', status: 'open', due: '2026-12-01', children: [] }] };
const course = { id: 'isb200', title: 'Ratios', summary: 'S', units: [{ title: 'Balance', summary: 'u', items: [{ title: 'A ratio', kind: 'lesson' }] }] };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refs-'));
fs.writeFileSync(path.join(dir, 'Venue.md'), '# Venue\n\nThe hall holds 80.\n');
// A real plain vault with the seam calls (checkPath, exists); `read` gives the note text as Vault.read does.
const { Vault } = require('../src/main/vault');
const real = new Vault(); const opened = real.open(dir);
const vault = new Proxy(real, { get: (t, k) => (k === 'read' ? async (p) => ({ content: fs.readFileSync(path.join(dir, p), 'utf8') }) : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
before(() => opened);
after(() => real.close());
const notes = { list: async () => ({ notes: [{ id: '0123456789abcdef', text: 'Venue options\nHall A' }] }) };

registry.register('plan', plansResolver({ list: async () => [plan] }));
registry.register('course', coursesResolver({ course: async (id) => { if (id !== 'isb200') throw new Error('x'); return course; }, list: async () => [course] }));
registry.register('quicknote', quickNotesResolver(notes));
registry.register('file', filesResolver(vault));
registry.register('web', webResolver);

test('parse accepts well-formed addresses and refuses the rest', () => {
  const r = parseRef('integra://open/plan/ab12cd/card/c12a#x=1?vault=v');
  assert.equal(r, null); // '?' after '#' belongs to the hash and breaks the anchor
  const ok = parseRef('integra://open/plan/ab12cd/card/c12a?vault=v1');
  assert.deepEqual([ok.kind, ok.id, ok.sub.card, ok.vault], ['plan', 'ab12cd', 'c12a', 'v1']);
  for (const bad of ['integra://open/nope/x', 'integra://open/plan/AB', 'integra://open/plan/ab12cd/card', 'integra://open/plan/ab12cd/card/c12a/card/c12a',
    'integra://open/plan/../x', 'integra://open/plan/ab12cd?vault=a%20b', 'integra://u:p@open/plan/ab12cd', 'javascript:alert(1)', 'integra://open/course/a/unit/0', null, 5]) {
    assert.equal(parseRef(bad), null, String(bad));
  }
  assert.equal(refUri('course', 'isb200', [['unit', '2'], ['step', '3']]), 'integra://open/course/isb200/unit/2/step/3');
  assert.equal(refUri('plan', 'bad id'), null);
});

test('plans and cards resolve, and a missing plan is elsewhere', async () => {
  const [p, c, gone, nocard] = await resolve(['integra://open/plan/ab12cd', 'integra://open/plan/ab12cd/card/c12a',
    'integra://open/plan/ffff00', 'integra://open/plan/ab12cd/card/zzzz']);
  assert.equal(p.title, 'Launch plan');
  assert.deepEqual([c.title, c.where, c.excerpt], ['Venue booked', 'Launch plan', 'Open · Due 2026-12-01']);
  assert.equal(gone.access, 'elsewhere');
  assert.equal(nocard.access, 'missing');
  assert.deepEqual(await open('integra://open/plan/ab12cd/card/c12a'), { view: 'goals', args: { plan: 'ab12cd', card: 'c12a' } });
});

test('an unreachable item gives no title and cannot be opened', async () => {
  const [r] = await resolve(['integra://open/plan/ffff00']);
  assert.equal(r.title, '');
  assert.equal(await open('integra://open/plan/ffff00'), null);
});

test('courses, units and steps', async () => {
  const [a, b, c, d, e] = await resolve(['integra://open/course/isb200', 'integra://open/course/isb200/unit/1',
    'integra://open/course/isb200/unit/1/step/1', 'integra://open/course/isb200/unit/1/step/2', 'integra://open/course/nope']);
  assert.deepEqual([a.title, b.title, c.title, c.excerpt, d.access, e.access], ['Ratios', 'Balance', 'A ratio', 'Lesson', 'missing', 'elsewhere']);
});

test('quick notes, files, folders, web', async () => {
  const out = await resolve(['integra://open/quicknote/0123456789abcdef', 'integra://open/quicknote/fedcba9876543210', 'Venue.md', 'Venue.md#Heading', 'Gone.md', '../x.md', 'https://www.example.org/a/b', 'https://u:p@example.org/', 'javascript:1']);
  assert.deepEqual(out.map((r) => r.access), ['ok', 'missing', 'ok', 'ok', 'missing', 'missing', 'ok', 'missing', 'missing']);
  assert.deepEqual([out[0].title, out[0].excerpt, out[2].title, out[2].excerpt, out[6].title], ['Venue options', 'Hall A', 'Venue', 'The hall holds 80.', 'example.org']);
  assert.equal((await open('Venue.md#page=2')).args.anchor, 'page=2');
});

test('the vault root symlink escape does not resolve', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'refs-out-'));
  fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  const [r] = await resolve(['link/secret.md']);
  assert.equal(r.access, 'missing');
  assert.equal(r.excerpt, '');
});

test('batches are capped, search is access-filtered by kind, asRef refuses junk', async () => {
  await assert.rejects(() => resolve(new Array(101).fill('Venue.md')));
  const rows = await registry.search('venue', {}, { kinds: ['plan', 'quicknote'] });
  assert.deepEqual(rows.map((r) => r.kind).sort(), ['plan', 'quicknote']);
  assert.equal(asRef('x'.repeat(2001)), null);
  assert.equal(asRef('integra://open/plan/AB'), null);
});
