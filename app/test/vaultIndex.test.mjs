/*
 * The link index.
 *
 * `linksIn` and `keyOf` are the whole of the parsing, and they are pure, so they carry most
 * of the weight here. The index itself is tested against a fake vault — the point of those
 * tests is the *incremental* behaviour, because re-reading every file on every question is
 * exactly the thing this module exists to stop doing, and a cache that silently never hits
 * still returns correct answers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { VaultIndex, linksIn, keyOf } = require('../src/main/vaultIndex.js');

// --- parsing ------------------------------------------------------------------------------

test('a plain wikilink is found with its line and context', () => {
  const found = linksIn('first\nsee [[Some note]] for more\nlast');
  assert.equal(found.length, 1);
  assert.equal(found[0].target, 'Some note');
  assert.equal(found[0].line, 2);
  assert.equal(found[0].text, 'see [[Some note]] for more');
});

test('an alias is kept and does not become the target', () => {
  const [link] = linksIn('[[Primitive accumulation|that chapter]]');
  assert.equal(link.target, 'Primitive accumulation');
  assert.equal(link.alias, 'that chapter');
});

test('a heading anchor is not part of the target', () => {
  const [link] = linksIn('[[Some note#A heading]]');
  assert.equal(link.target, 'Some note');
  assert.equal(link.key, 'some note');
});

test('several links on one line are all found', () => {
  const found = linksIn('[[one]] and [[two]] and [[three]]');
  assert.deepEqual(found.map((l) => l.target), ['one', 'two', 'three']);
});

test('a link inside a fenced block is an example, not a link', () => {
  const found = linksIn('real [[yes]]\n```\ncode [[no]]\n```\nafter [[also]]');
  assert.deepEqual(found.map((l) => l.target), ['yes', 'also']);
});

test('a fence closes only on its own marker', () => {
  // ``` inside a ~~~ block is content, so the block runs to the ~~~ and the link stays out.
  const found = linksIn('~~~\n```\n[[hidden]]\n~~~\n[[visible]]');
  assert.deepEqual(found.map((l) => l.target), ['visible']);
});

test('an empty or malformed link is not a link', () => {
  assert.deepEqual(linksIn('[[]] [[ ]] [single] [[unclosed'), []);
});

// --- keys ------------------------------------------------------------------------------------

test('a path, a bare name and a filename all key the same', () => {
  assert.equal(keyOf('notes/Some Note.md'), 'some note');
  assert.equal(keyOf('Some Note'), 'some note');
  assert.equal(keyOf('SOME NOTE.markdown'), 'some note');
});

// --- the index --------------------------------------------------------------------------------

/** A vault made of strings: the index only needs `tree`, `resolve`, `readBytes` and `isOpen`. */
function fakeVault(files) {
  return {
    isOpen: true,
    files: new Map(Object.entries(files)),
    resolve: (rel) => rel,
    // the index reads through the vault; the tests count and fake the reads at fs.readFile
    readBytes: async (rel) => (await import('node:fs/promises')).default.readFile(rel),
    async tree(relDir = '') {
      if (relDir) return [];
      return [...this.files.entries()].map(([path, { mtimeMs }]) => ({
        kind: 'file', path, editable: true, mtimeMs,
      }));
    },
  };
}

test('unchanged builds reuse backlinks, while changes and removals refresh them', async () => {
  const vault = fakeVault({ 'a.md': { mtimeMs: 1, content: '[[Target]]' } });
  vault.readBytes = async rel => Buffer.from(vault.files.get(rel).content);
  const index = new VaultIndex(vault);
  await index.build();
  const original = index.reverse.get('target');
  await index.build();
  assert.equal(index.reverse.get('target'), original, 'unchanged scans should not recreate link records');
  vault.files.set('a.md', { mtimeMs: 2, content: '[[Changed]]' });
  await index.build();
  assert.equal(index.reverse.has('target'), false);
  assert.equal(index.reverse.get('changed').length, 1);
  vault.files.delete('a.md');
  await index.build();
  assert.equal(index.reverse.size, 0);
});

test('backlinks name the notes that point at a note, with the mention line', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: 'see [[Target]] here' },
    'b.md': { mtimeMs: 1, content: 'no links' },
    'sub/c.md': { mtimeMs: 1, content: 'also [[target]] and again [[Target]]' },
    'Target.md': { mtimeMs: 1, content: 'I am the target' },
  });
  const index = new VaultIndex(vault);
  t.mock.method(await import('node:fs/promises').then((m) => m.default), 'readFile',
    async (p) => vault.files.get(p).content);

  const found = await index.backlinks('Target.md');
  assert.deepEqual(found.map((f) => f.path), ['a.md', 'sub/c.md']);
  assert.equal(found[0].mentions[0].line, 1);
  assert.equal(found[1].mentions.length, 2, 'two mentions in one note are both listed');
});

test('a note does not list itself', async (t) => {
  const vault = fakeVault({ 'self.md': { mtimeMs: 1, content: 'I link to [[self]]' } });
  const index = new VaultIndex(vault);
  t.mock.method(await import('node:fs/promises').then((m) => m.default), 'readFile',
    async (p) => vault.files.get(p).content);

  assert.deepEqual(await index.backlinks('self.md'), []);
});

test('an unchanged file is not read a second time', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: '[[x]]' },
    'b.md': { mtimeMs: 1, content: '[[x]]' },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  let reads = 0;
  t.mock.method(fsp, 'readFile', async (p) => { reads += 1; return vault.files.get(p).content; });

  await index.build();
  assert.equal(reads, 2, 'the first build reads everything');

  await index.build();
  assert.equal(reads, 2, 'nothing changed, so nothing is re-read');

  vault.files.get('b.md').mtimeMs = 2;
  vault.files.get('b.md').content = '[[y]]';
  await index.build();
  assert.equal(reads, 3, 'only the file whose mtime moved is re-read');

  assert.deepEqual((await index.backlinks('y.md')).map((f) => f.path), ['b.md']);
  assert.deepEqual((await index.backlinks('x.md')).map((f) => f.path), ['a.md']);
});

test('a deleted file stops producing backlinks', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: '[[x]]' },
    'b.md': { mtimeMs: 1, content: '[[x]]' },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  assert.equal((await index.backlinks('x.md')).length, 2);
  vault.files.delete('b.md');
  assert.deepEqual((await index.backlinks('x.md')).map((f) => f.path), ['a.md']);
});

test('unresolved links are the ones pointing at no note', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: '[[b]] and [[nowhere]]' },
    'b.md': { mtimeMs: 1, content: 'here' },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  const out = await index.unresolved();
  assert.deepEqual(out.map((u) => u.target), ['nowhere']);
});

test('concurrent builds share one pass', async (t) => {
  const vault = fakeVault({ 'a.md': { mtimeMs: 1, content: '[[x]]' } });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  let reads = 0;
  t.mock.method(fsp, 'readFile', async (p) => { reads += 1; return vault.files.get(p).content; });

  await Promise.all([index.build(), index.build(), index.build()]);
  assert.equal(reads, 1, 'three callers, one read');
});

// --- vocabulary ---------------------------------------------------------------------------

/** Frontmatter is parsed by the renderer's own module, so these are real YAML blocks. */
const withFrontmatter = (body) => `---\n${body}\n---\n\n# Note\n`;

test('property names are collected across the vault, most-used first', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: withFrontmatter('title: A\ntags:\n  - x') },
    'b.md': { mtimeMs: 1, content: withFrontmatter('title: B\nstatus: draft') },
    'c.md': { mtimeMs: 1, content: withFrontmatter('title: C') },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  const { keys } = await index.properties();
  assert.equal(keys[0], 'title', 'used by three notes');
  assert.deepEqual([...keys].sort(), ['status', 'tags', 'title']);
});

test('list values are collected and ranked by how often they are used', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: withFrontmatter('tags:\n  - method\n  - history') },
    'b.md': { mtimeMs: 1, content: withFrontmatter('tags:\n  - history') },
    'c.md': { mtimeMs: 1, content: withFrontmatter('tags:\n  - history\n  - draft') },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  const { values } = await index.properties();
  assert.equal(values.tags[0], 'history', 'three uses beats one');
  assert.deepEqual([...values.tags].sort(), ['draft', 'history', 'method']);
});

test('a short scalar is vocabulary; a long one is prose', async (t) => {
  const long = 'x'.repeat(60);
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: withFrontmatter(`status: draft\nsummary: ${long}`) },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  const { keys, values } = await index.properties();
  assert.ok(keys.includes('summary'), 'the name is still worth suggesting');
  assert.deepEqual(values.status, ['draft']);
  assert.deepEqual(values.summary, [], 'the prose itself is not');
});

test('a note without frontmatter contributes nothing and breaks nothing', async (t) => {
  const vault = fakeVault({
    'a.md': { mtimeMs: 1, content: '# Just a note\n\ntext' },
    'b.md': { mtimeMs: 1, content: withFrontmatter('tags:\n  - x') },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  assert.deepEqual((await index.properties()).keys, ['tags']);
});

// --- retrieval ------------------------------------------------------------------------------

test('search returns the contract shape, ranked, excerpted', async (t) => {
  const vault = fakeVault({
    'archive/Primitive accumulation.md': {
      mtimeMs: 1,
      content: '# Primitive accumulation\n\nThe divorce of the producer from the means.',
    },
    'meetings/weekly.md': {
      mtimeMs: 1,
      content: 'Read the chapter on enclosure again, it connects to accumulation.',
    },
    'inbox.md': { mtimeMs: 1, content: 'Nothing relevant here at all.' },
  });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  const hits = await index.search('primitive accumulation', 8);

  assert.equal(hits[0].path, 'archive/Primitive accumulation.md', 'the note it is about');
  assert.deepEqual(hits.map((h) => h.path).includes('inbox.md'), false, 'no query term');

  // The shape `project_vault_turn` reads, and nothing else. The score is deliberately not
  // here: a number no policy produced has no place in the state a policy reads.
  assert.deepEqual(Object.keys(hits[0]).sort(), ['id', 'path', 'text', 'title']);
  assert.equal(hits[0].title, 'Primitive accumulation');
  assert.ok(hits[0].text.includes('divorce'), 'the excerpt is the note, not the path');
});

test('search reads only the notes it returns', async (t) => {
  const files = {};
  for (let i = 0; i < 40; i += 1) {
    files[`note-${i}.md`] = { mtimeMs: 1, content: `enclosure ${i} and some filler words` };
  }
  const vault = fakeVault(files);
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  let reads = 0;
  t.mock.method(fsp, 'readFile', async (p) => { reads += 1; return vault.files.get(p).content; });

  await index.build();
  assert.equal(reads, 40, 'the index read everything once, as it always does');

  reads = 0;
  const hits = await index.search('enclosure', 5);
  // The whole point of the change: the scan this replaces opened every file in the vault on
  // every question. This opens the five it is about to return.
  assert.equal(hits.length, 5);
  assert.equal(reads, 5, 'one read per hit, not one per note');
});

test('a query matching nothing returns nothing', async (t) => {
  const vault = fakeVault({ 'a.md': { mtimeMs: 1, content: 'text' } });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  t.mock.method(fsp, 'readFile', async (p) => vault.files.get(p).content);

  assert.deepEqual(await index.search('zzzzz', 8), []);
});

test('an accepted edit costs one re-read, not the whole vault', async (t) => {
  const vault = fakeVault({ 'a.md': { mtimeMs: 1, content: '[[x]]' }, 'b.md': { mtimeMs: 1, content: '[[x]]' } });
  const index = new VaultIndex(vault);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  let reads = 0;
  t.mock.method(fsp, 'readFile', async (p) => { reads += 1; return vault.files.get(p).content; });
  await index.build();
  vault.files.get('a.md').content = '[[y]]';          // written within the same mtime tick
  index.forget('a.md');
  await index.build();
  assert.equal(reads, 3);
  assert.deepEqual((await index.backlinks('y.md')).map((f) => f.path), ['a.md']);
});

test('a build for the previous vault stops writing once the index is cleared', async (t) => {
  const old = fakeVault({ 'old.md': { mtimeMs: 1, content: '[[x]]' } });
  const index = new VaultIndex(old);
  const fsp = await import('node:fs/promises').then((m) => m.default);
  let release; const gate = new Promise((r) => { release = r; });
  t.mock.method(fsp, 'readFile', async (p) => { await gate; return index.vault.files.get(p)?.content ?? ''; });
  const stale = index.build();
  index.vault = fakeVault({ 'new.md': { mtimeMs: 1, content: '[[x]]' } });
  index.clear();
  const fresh = index.build();
  release(); await Promise.all([stale, fresh]);
  assert.deepEqual([...index.files.keys()], ['new.md']);
});
