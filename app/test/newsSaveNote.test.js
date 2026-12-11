'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { articleMarkdown, articleNote } = require('../src/main/news/newsArticles');
const { cleanFolder, saveFolder } = require('../src/main/saveFolders');
const { renameSource } = require('../src/main/news/feedSetWrite');

const para = (n) => `<p>Paragraph ${n} carries enough words about the climate and extraction story to count as real prose here.</p>`;

test('Save as note keeps the article and drops the page around it', () => {
  const html = `<html><body><nav><a href="/">Home</a> Menu</nav><header>Site</header>
    <article><h1>Big story</h1>${para(1)}<p>With <strong>bold</strong>, <a href="https://e.org/x?utm_source=feed">a link</a> and <a href="javascript:alert(1)">no link</a>.</p>
    <ul><li>one</li><li>two</li></ul><script>steal()</script><img src="https://tracker.example/p.gif">${para(2)}${para(3)}</article>
    <aside>Related</aside><footer>© Site</footer></body></html>`;
  const md = articleMarkdown(html);
  assert.match(md, /^## Big story/);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /\[a link\]\(https:\/\/e\.org\/x\)/);
  assert.match(md, /- one\n- two/);
  for (const gone of ['Menu', 'Related', '©', 'steal', 'tracker', 'javascript']) assert.ok(!md.includes(gone), gone);
  assert.equal(articleMarkdown('<p>Too short.</p>'), '');
});

test('the note says where it came from and links back', () => {
  const note = articleNote({ title: 'A [title]', link: 'https://e.org/a', source: 'One', published: Date.UTC(2026, 10, 3), body: 'Body' });
  assert.match(note, /^---\nintegra: saved-news\ntitle: "A \[title\]"\nsource: "One"\nlink: https:\/\/e\.org\/a\npublished: 2026-11-03\n/);
  assert.match(note, /# A \\\[title\\\]\n\nBody\n\n\[Read the original\]\(https:\/\/e\.org\/a\)\n$/);
});

test('save folders stay inside the vault', () => {
  assert.equal(cleanFolder(' Clippings/Web/ '), 'Clippings/Web');
  assert.equal(cleanFolder('a\\b/./c'), 'a/b/c');
  assert.equal(cleanFolder(''), '');
  for (const bad of ['../out', 'a/../../b', 'x:y', 'a\nb']) assert.throws(() => cleanFolder(bad));
  assert.equal(saveFolder({}, 'news'), 'News');
  assert.equal(saveFolder({}, 'web'), '');
  assert.equal(saveFolder({ newsSaveFolder: 'Reading' }, 'news'), 'Reading');
  assert.equal(saveFolder({ newsSaveFolder: '../x' }, 'news'), 'News');
});

test('renaming a source changes only its title', () => {
  const note = '## Sources\n- [Old](https://a.org) · feed: https://a.org/rss · muted: yes\n- [Other](https://b.org)\n';
  assert.equal(renameSource(note, 'https://a.org', 'New [name]'), '## Sources\n- [New  name](https://a.org) · feed: https://a.org/rss · muted: yes\n- [Other](https://b.org)\n');
  assert.equal(renameSource(note, 'https://a.org', '  '), note);
  assert.match(renameSource(note, 'https://a.org', 'Costs $1 $2'), /^## Sources\n- \[Costs \$1 \$2\]\(https:\/\/a\.org\)/);
});

test('feed sets stay out of the file tree; saved notes and folders the person made stay in', () => {
  const { pruneTree } = require('../src/main/hiddenNotes');
  const tree = [
    { kind: 'dir', path: 'News', name: 'News', children: [
      { kind: 'file', path: 'News/Climate.md', name: 'Climate.md' },
      { kind: 'file', path: 'News/Story.md', name: 'Story.md' },
    ] },
    { kind: 'dir', path: 'Feeds', name: 'Feeds', children: [{ kind: 'file', path: 'Feeds/Only.md', name: 'Only.md' }] },
    { kind: 'dir', path: 'Empty', name: 'Empty', children: [] },
    { kind: 'file', path: 'Welcome.md', name: 'Welcome.md' },
  ];
  const shown = pruneTree(tree, new Set(['News/Climate.md', 'Feeds/Only.md']));
  assert.deepEqual(shown.map((n) => n.path), ['News', 'Empty', 'Welcome.md']);
  assert.deepEqual(shown[0].children.map((n) => n.path), ['News/Story.md']);
  assert.equal(pruneTree(tree, new Set()), tree);
});
