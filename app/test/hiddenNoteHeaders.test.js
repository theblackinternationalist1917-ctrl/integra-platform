'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hiddenPaths, pruneTree } = require('../src/main/hiddenNotes');

function fixture(contents) {
  let reads = 0, bytesRead = 0;
  const vault = { isOpen: true, root: '/fixture', generation: 1,
    async readRange(path, start, end) {
      reads++;
      const bytes = Buffer.from(contents[path]).subarray(start, end);
      bytesRead += bytes.length;
      return bytes;
    } };
  const index = { vault, files: new Map(), generation: 1,
    filesWith() { throw new Error('Tree must not wait for the full search/document index'); } };
  const nodes = Object.entries(contents).map(([path, text]) => ({ kind: 'file', path,
    editable: /\.md$/.test(path), size: Buffer.byteLength(text), mtimeMs: 1 }));
  return { vault, index, nodes, reads: () => reads, bytes: () => bytesRead };
}

test('tree hides feed sets immediately without building the search/document index', async () => {
  const f = fixture({ 'note.md': '# A note\n' + 'body '.repeat(100000),
    'set.md': '---\nintegra: "feeds"\n---\n## Sources\n', 'saved.md': '---\nintegra: saved-news\n---\nArticle',
    'slow.pdf': 'PDF extraction must never run' });
  const hidden = await hiddenPaths(f.index, f.nodes);
  assert.deepEqual([...hidden], ['set.md']);
  assert.deepEqual(pruneTree(f.nodes, hidden).map(n => n.path), ['note.md', 'saved.md', 'slow.pdf']);
  assert.equal(f.reads(), 3);
  assert.ok(f.bytes() < 1024, 'read headers, not large note bodies or documents');
  await hiddenPaths(f.index, f.nodes);
  assert.equal(f.reads(), 3, 'unchanged headers are cached');
});

test('edited headers, deletions and vault switches invalidate cached classifications', async () => {
  const text = { 'a.md': '---\nintegra: feeds\n---\n' };
  const f = fixture(text);
  assert.equal((await hiddenPaths(f.index, f.nodes)).size, 1);
  text['a.md'] = '# Ordinary note'; f.nodes[0].mtimeMs++;
  assert.equal((await hiddenPaths(f.index, f.nodes)).size, 0);
  await hiddenPaths(f.index, []);
  text['a.md'] = '---\nintegra: feeds\n---\n';
  assert.equal((await hiddenPaths(f.index, f.nodes)).size, 1);
  text['a.md'] = '# Other vault'; f.vault.generation++;
  assert.equal((await hiddenPaths(f.index, f.nodes)).size, 0);
});

test('long headers, list values and delimiter boundaries use the normal frontmatter parser', async () => {
  const f = fixture({ 'long.md': '---\n#' + 'x'.repeat(506) + '\nintegra:\n  - feeds\n---\nbody',
    'unfinished.md': '---\nintegra: feeds\n', 'body.md': '# Note\n---\nintegra: feeds\n---\n' });
  assert.deepEqual([...await hiddenPaths(f.index, f.nodes)], ['long.md']);
});

test('in-flight header reads cannot return a previous vault classification', async () => {
  const f = fixture({ 'a.md': '---\nintegra: feeds\n---\n' });
  const read = f.vault.readRange;
  f.vault.readRange = async (...args) => { const bytes = await read(...args); f.vault.generation++; return bytes; };
  await assert.rejects(hiddenPaths(f.index, f.nodes), /Vault changed/);
});

for (const sealed of [false, true]) test(`${sealed ? 'sealed' : 'plain'} vault tree does not wait for pending document extraction`, { timeout: 5000 }, async () => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { Vault } = require('../src/main/vault');
  const { VaultIndex } = require('../src/main/vaultIndex');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tree-headers-'));
  const root = path.join(dir, 'vault'), vault = new Vault();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  try {
    if (sealed) {
      const { SealedBackend } = require('../src/main/sealed/sealedBackend');
      const { random } = require('../src/main/sealed/crypto');
      await vault.openSealed(await SealedBackend.create(root, { deviceId: 'test', unlockKey: random(32), recoveryKey: random(32) }), root);
    } else { await fs.mkdir(root); await vault.open(root); }
    await vault.create('Research/note.md', '# A visible note');
    await vault.create('Feeds/set.md', '---\nintegra: feeds\n---\n## Sources\n');
    await vault.createBytes('book.pdf', Buffer.from('fixture'));
    let started;
    const extracting = new Promise(resolve => { started = resolve; });
    const index = new VaultIndex(vault, { extractPdf: async () => { started(); return pending; } });
    const building = index.build();
    await extracting;
    const nodes = await vault.tree();
    const hidden = await hiddenPaths(index, nodes);
    assert.deepEqual([...hidden], ['Feeds/set.md']);
    assert.deepEqual(pruneTree(nodes, hidden).map(n => n.path), ['Research', 'book.pdf']);
    release({ pages: ['Book text'] });
    await building;
    assert.ok(index.files.has('book.pdf'), 'background search indexing still completes');
  } finally {
    release({ pages: [] });
    await vault.close(); await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a slow first scan answers at the budget, then reports the hidden notes it finds', async () => {
  const f = fixture({ 'set.md': '---\nintegra: feeds\n---\n' });
  const read = f.vault.readRange;
  f.vault.readRange = async (...a) => { await new Promise(r => setTimeout(r, 60)); return read(...a); };
  let late = 0;
  const hidden = await hiddenPaths(f.index, f.nodes, { budgetMs: 5, onLate: () => late++ });
  assert.equal(hidden.size, 0, 'the tree is not held for the scan');
  await new Promise(r => setTimeout(r, 400));
  assert.equal(late, 1);
  assert.equal((await hiddenPaths(f.index, f.nodes, { budgetMs: 5, onLate: () => late++ })).size, 1, 'the next call is cached');
});
