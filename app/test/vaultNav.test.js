'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { globMatcher, list, grep } = require('../src/main/vaultNav');
const { Vault } = require('../src/main/vault');

const NOTES = {
  'Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md': 'Title\nA speech by Comrade Kollontai.\nNothing else.\n',
  'Hermes Output/Transcriptions/CAF - Workers Councils - 1920.md': 'Councils.\nKollontai is not here, but KOLLONTAI  is.\n',
  'Templates/Credit - Title - Year.md': '# LIBRARY TEXT TEMPLATE\nauthor:\n',
  'Index.md': 'See [[Credit - Title - Year]].\n',
};

async function vault(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-nav-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(NOTES)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return rel => path.join(root, rel);
}

test('a glob matches names without a slash and paths with one, case-insensitively', () => {
  assert.ok(globMatcher('*1921*')('Hermes Output/Transcriptions/ICP - X - 1921.md'));
  assert.ok(globMatcher('credit*')('Templates/Credit - Title - Year.md'));
  assert.ok(globMatcher('Hermes Output/**/*.md')('Hermes Output/Transcriptions/a.md'));
  assert.ok(!globMatcher('Hermes Output/*.md')('Hermes Output/Transcriptions/a.md'));
  assert.ok(globMatcher('1920')('Hermes Output/Transcriptions/CAF - Workers Councils - 1920.md'));
});

test('listing: folders with counts when nothing is asked, names when a pattern is', () => {
  const overview = list(Object.keys(NOTES));
  assert.equal(overview.total, 4);
  assert.deepEqual(overview.folders.find(f => f.path === 'Hermes Output/Transcriptions'), { path: 'Hermes Output/Transcriptions', notes: 2 });
  assert.deepEqual(list(Object.keys(NOTES), { pattern: '*192?*' }).notes.length, 2);
  assert.deepEqual(list(Object.keys(NOTES), { pattern: '*1921*', limit: 1 }), { total: 1, notes: [Object.keys(NOTES)[0]] });
});

test('grep finds every matching line with its number, most matches first, spacing and case ignored', async t => {
  const resolve = await vault(t);
  const found = await grep(Object.keys(NOTES), resolve, { text: 'kollontai' });
  assert.equal(found.total, 2); assert.equal(found.file_total, 2);
  const [first] = found.files;
  assert.equal(first.path, 'Hermes Output/Transcriptions/CAF - Workers Councils - 1920.md');
  assert.deepEqual(first.hits, [{ line: 2, text: 'Kollontai is not here, but KOLLONTAI  is.' }]);
  assert.match(first.revision, /^[0-9a-f]{64}$/);
  assert.equal((await grep(Object.keys(NOTES), resolve, { text: 'KOLLONTAI is' })).total, 1);
  const scoped = await grep(Object.keys(NOTES), resolve, { text: 'kollontai', path: '*1921*' });
  assert.deepEqual(scoped.files.map(f => f.path), ['Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md']);
  await assert.rejects(grep(Object.keys(NOTES), resolve, { text: '  ' }));
});

test('with ripgrep: regular expressions, spacing-insensitive text, a scope, and a bad pattern refused', async t => {
  const ripgrep = require('../src/main/ripgrep');
  assert.ok(ripgrep.binary(), 'vendor/ripgrep/rg is missing: npm run fetch-ripgrep');
  const resolve = await vault(t); const root = path.dirname(path.dirname(path.dirname(resolve(Object.keys(NOTES)[0]))));
  const paths = Object.keys(NOTES);
  const alternatives = await grep(paths, resolve, { text: 'Kollontai|Councils', regex: true, root });
  assert.equal(alternatives.total, 3);
  const spaced = await grep(paths, resolve, { text: 'kollontai is', root });
  assert.deepEqual(spaced.files[0].hits[0], { line: 2, text: 'Kollontai is not here, but KOLLONTAI  is.', at: 0 });
  assert.match(spaced.files[0].revision, /^[0-9a-f]{64}$/);
  const scoped = await grep(paths, resolve, { text: 'kollontai', path: '*1921*', root });
  assert.deepEqual(scoped.files.map(f => f.path), [paths[0]]);
  await assert.rejects(grep(paths, resolve, { text: '(unclosed', regex: true, root }), /unclosed/);
  const plain = await grep(paths, resolve, { text: '(unclosed', root });           // plain text is never a pattern
  assert.equal(plain.total, 0);
});

test('ripgrep keeps non-English text whole across a large output, and finds the match in it', async t => {
  const { search } = require('../src/main/ripgrep');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-rg-utf8-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  // Thousands of multi-byte lines, so ripgrep's output arrives in many chunks and some
  // characters straddle a chunk boundary.
  let text = '';
  for (let i = 0; i < 4000; i++) text += 'ééé 剰余価値 '.repeat(20) + `needle ${i} 剰余\n`;
  await fs.writeFile(path.join(root, 'many.md'), text);
  const found = await search({ root, text: 'needle', files: ['many.md'], perNote: 5000, maxPerFile: 5000 });
  const hits = found.files[0].hits;
  assert.equal(hits.length, 4000);
  for (const hit of hits) {
    assert.ok(!hit.text.includes('\uFFFD'), `line ${hit.line} was garbled`);
    assert.ok(hit.text.slice(hit.at).startsWith('needle'), `line ${hit.line}: offset ${hit.at} misses the match`);
  }
});

test('grep excludes an outside symlink with both the bundled search tool and fallback', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-nav-link-'));
  const root = path.join(base, 'vault');
  await fs.mkdir(root);
  await fs.writeFile(path.join(base, 'outside.txt'), 'synthetic confidential marker\n');
  await fs.symlink(path.join(base, 'outside.txt'), path.join(root, 'linked.md'));
  const vault = new Vault(); await vault.open(root);
  t.after(async () => { await vault.close(); await fs.rm(base, { recursive: true, force: true }); });
  const resolve = rel => vault.resolve(rel);
  for (const options of [{ root }, {}]) {
    const found = await grep(['linked.md'], resolve, { text: 'synthetic confidential marker', path: 'linked.md', ...options });
    assert.deepEqual(found, { total: 0, file_total: 0, files: [] });
  }
});

test('grep on a sealed vault gives the same answer as on a plain folder', async t => {
  const { SealedBackend } = require('../src/main/sealed/sealedBackend');
  const { random } = require('../src/main/sealed/crypto');
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-nav-sealed-'));
  const dir = path.join(base, 'v');
  const sealed = new Vault();
  await sealed.openSealed(await SealedBackend.create(dir, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) }), dir);
  t.after(async () => { await sealed.close(); await fs.rm(base, { recursive: true, force: true }); });
  for (const [name, text] of Object.entries(NOTES)) await sealed.create(name, text);
  const plainResolve = await vault(t);
  const paths = Object.keys(NOTES);
  const resolve = plainResolve;
  for (const query of [{ text: 'kollontai' }, { text: 'KOLLONTAI is' }, { text: 'kollontai', path: '*1921*' }]) {
    const a = await grep(paths, resolve, query);
    const b = await grep(paths, resolve, { ...query, sealed });
    assert.deepEqual(b.files.map(f => [f.path, f.count, f.revision]), a.files.map(f => [f.path, f.count, f.revision]));
    assert.equal(b.total, a.total); assert.equal(b.file_total, a.file_total);
  }
  const rx = await grep(paths, resolve, { text: 'Kollontai|Councils', regex: true, sealed });
  assert.equal(rx.total, 3);
  await assert.rejects(grep(paths, resolve, { text: '  ', sealed }));
});
