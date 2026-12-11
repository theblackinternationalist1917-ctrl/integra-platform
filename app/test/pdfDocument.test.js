'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { VaultIndex } = require('../src/main/vaultIndex');
const { VaultHost } = require('../src/main/vaultHost');

/** Two pages of known lines: what the page's reader would hand back for a PDF. */
const PAGES = ['Page one line A\nPage one line B', 'Page two line C\nPage two line D\nPage two line E'];
const PAGES_AS_TEXT = 'Page one line A\nPage one line B\n\nPage two line C\nPage two line D\nPage two line E';

/** A vault with one note and one PDF. `extractPdf` stands in for the page (js/pdfExtract.js). */
async function fixture(t, { extractPdf } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-pdfdoc-'));
  await fs.writeFile(path.join(root, 'note.md'), 'Alpha is in the note.\n');
  await fs.writeFile(path.join(root, 'Book.pdf'), '%PDF-1.4 (not really a PDF: only the reader reads it)\n');
  const vault = new Vault(); await vault.open(root);
  // The index and the host read a document through the same extractor, as main.js wires them.
  const extract = extractPdf === undefined ? async () => ({ pages: PAGES }) : extractPdf;
  const index = new VaultIndex(vault, { extractPdf: extract });
  const host = new VaultHost(vault, index, { extractPdf: extract });
  t.after(async () => { await vault.close(); await fs.rm(root, { recursive: true, force: true }); });
  return { host, vault, index, root };
}

test('a PDF reads as its text, its pages separated by a blank line', async t => {
  const { host } = await fixture(t);
  const read = await host.read('Book.pdf');
  assert.equal(read.content, PAGES_AS_TEXT);
  assert.equal(read.exists, true);
  assert.equal(read.editor_revision, null);
  assert.match(read.revision, /^[0-9a-f]{64}$/);
  assert.equal((await host.read('Book.pdf')).revision, read.revision, 'the same text, the same revision');
});

test('a cited line of a PDF maps back to the page it is on', async t => {
  const { host } = await fixture(t);
  await host.read('Book.pdf');
  assert.equal(await host.pageOf('Book.pdf', 1), 1, "page one's first line");
  assert.equal(await host.pageOf('Book.pdf', 2), 1, "page one's last line");
  assert.equal(await host.pageOf('Book.pdf', 3), 1, 'the blank line between the pages still reads as page one');
  assert.equal(await host.pageOf('Book.pdf', 4), 2, "page two's first line");
  assert.equal(await host.pageOf('Book.pdf', 6), 2, "page two's last line");
  assert.equal(await host.pageOf('note.md', 2), null, 'a note has no pages');
});

test('the pages of a PDF are counted from the text the engine will cite', async t => {
  const { host } = await fixture(t, { extractPdf: async () => ({ pages: ['', 'second page'] }) });
  const read = await host.read('Book.pdf');
  assert.equal(read.content, '\n\nsecond page');
  assert.equal(await host.pageOf('Book.pdf', 1), 1);
  assert.equal(await host.pageOf('Book.pdf', 3), 2, 'an empty first page still takes its line and the blank');
});

test('the PDF is listed beside the notes, and grep stays over the notes', async t => {
  const { host, index } = await fixture(t);
  const listed = await host.handle('vault.list', { pattern: '*' });
  assert.deepEqual(listed.notes.sort(), ['Book.pdf', 'note.md']);
  assert.equal((await host.handle('vault.list', { stat: true })).total, 2);
  assert.equal((await host.handle('vault.grep', { text: 'Page one' })).total, 0, "a PDF's lines come from read, not from grep");
  assert.equal((await host.handle('vault.grep', { text: 'Alpha' })).total, 1);
  await index.build();
  assert.deepEqual([...index.files.keys()].sort(), ['Book.pdf', 'note.md'], 'a document is an entry like a note');
});

test('a question finds the PDF by its text, and by its name', async t => {
  // Pages long enough to be split into passages, as a real document's are: a passage of page two
  // has to carry its own line numbers, since that is what a citation is.
  const page = (tag, lines) => Array.from({ length: lines }, (_, i) => `${tag} line ${i + 1} of this page says something of its own`).join('\n');
  const pages = [page('Alpha', 40), `Beta opens page two\n${page('Beta', 40)}`];
  const { host, index } = await fixture(t, { extractPdf: async () => ({ pages }) });
  await index.build();

  const byText = await index.searchPassages('opens page two', 8);
  assert.equal(byText[0].path, 'Book.pdf', 'its text is indexed like a note’s');
  assert.equal(byText[0].start_line, 42, 'page two begins at line 42 of the text');
  assert.match(byText[0].text, /Beta opens page two/);
  assert.equal(byText[0].title, 'Book', 'named without its extension');
  // The name alone finds it too: the title is scored in its own right (search.js score).
  assert.deepEqual([...new Set((await index.searchPassages('Book', 8)).map(h => h.path))], ['Book.pdf']);
  assert.equal((await index.search('Book', 8))[0].path, 'Book.pdf');

  // The same retrieval the engine asks for, through the host.
  const hits = await host.handle('vault.search', { query: 'opens page two' });
  assert.equal(hits[0].path, 'Book.pdf');
  assert.match(hits[0].text, /Beta opens page two/);
  assert.deepEqual([...new Set((await host.handle('vault.search', { query: 'Book' })).map(h => h.path))], ['Book.pdf']);
});

test('a PDF with no readable text is listed by name, but has nothing to quote', async t => {
  const { host, index } = await fixture(t, { extractPdf: async () => { throw new Error('scanned'); } });
  await index.build();
  // A document with no text cannot be *evidence* — there is nothing to quote — so retrieval is
  // empty for it, by its text and by its name alike. Its name is how it is found: list_notes.
  assert.deepEqual(await index.searchPassages('line C', 8), []);
  assert.deepEqual(await index.searchPassages('Book', 8), []);
  assert.deepEqual((await host.handle('vault.list', { pattern: '*' })).notes.sort(), ['Book.pdf', 'note.md']);
  await assert.rejects(host.read('Book.pdf'), /needs the app window|scanned/);
});

test('a document whose text could not be read is indexed again once it can be', async t => {
  let ready = false, tries = 0;
  const { host, index } = await fixture(t, { extractPdf: async () => { tries += 1; if (!ready) throw new Error('Reading a PDF needs the app window'); return { pages: PAGES }; } });
  await index.build();
  assert.deepEqual(await index.searchPassages('line C', 8), [], 'nothing to quote while it cannot be read');
  assert.deepEqual((await host.handle('vault.list', { pattern: '*' })).notes.sort(), ['Book.pdf', 'note.md'], 'still listed by name');
  ready = true;
  await index.build();
  const reads = tries;
  await index.build();
  assert.equal(tries, reads, 'and then the text is kept, not read again');
  assert.equal((await index.searchPassages('line C', 8))[0].path, 'Book.pdf', 'its text is found once it can be read');
});

test('the assistant reads a PDF and never writes one', async t => {
  const { host } = await fixture(t);
  await assert.rejects(host.apply({ path: 'Book.pdf', old_hash: 'a', exists: true, editor_revision: null, new_text: 'b', new_hash: 'c' }),
    /never changes one/);
  await assert.rejects(host.read('Book.pdf', true), /never changes one/);
  await assert.rejects(host.read('Notes.txt'), /markdown notes only/, 'other files stay out of reach');
});

test('a PDF that cannot be read says why, rather than reading as empty', async t => {
  const broken = await fixture(t, { extractPdf: async () => { throw new Error('Reading a PDF needs the app window'); } });
  await assert.rejects(broken.host.read('Book.pdf'), /needs the app window/);
  const scanned = await fixture(t, { extractPdf: async () => ({ pages: ['', ''] }) });
  await assert.rejects(scanned.host.read('Book.pdf'), /no text to read.*OCR/);
  const huge = await fixture(t, { extractPdf: async () => ({ pages: ['x'.repeat(1024 * 1024), 'y'.repeat(1024 * 1024), 'z'.repeat(1024 * 1024), 'w'.repeat(1024 * 1024)] }) });
  await assert.rejects(huge.host.read('Book.pdf'), /longer than the assistant can read/);
  const missing = await fixture(t);
  await assert.rejects(missing.host.read('Gone.pdf'), /ENOENT/);
});

test('with no reader wired the read says so instead of hanging', async t => {
  const { host } = await fixture(t, { extractPdf: null });
  await assert.rejects(host.read('Book.pdf'), /needs the app window/);
});

test('a PDF is extracted once, and again only when the file changes', async t => {
  let calls = 0;
  const { host, root } = await fixture(t, { extractPdf: async () => { calls += 1; return { pages: PAGES }; } });
  await host.read('Book.pdf');
  await host.read('Book.pdf');
  assert.equal(calls, 1);
  const later = new Date(Date.now() + 5000);
  await fs.utimes(path.join(root, 'Book.pdf'), later, later);
  await host.read('Book.pdf');
  assert.equal(calls, 2, 'a changed file is read again');
});

test('an in-flight PDF extraction cannot repopulate the index after a vault reset', async t => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const { index } = await fixture(t, { extractPdf: async () => { entered(); await waiting; return { pages: PAGES }; } });
  const build = index.build();
  await started;
  index.clear(); release();
  await build;
  assert.equal(index.files.size, 0);
  assert.equal(index.documents.texts.size, 0);
});

test('a spreadsheet reads as one page per sheet, is found by search, cites its sheet, and is never written', async t => {
  const SHEETS = ['Sheet: Budget\nItem\tPlanned\nRent\t$1,200.00', 'Sheet: Rates\nTax\t5%'];
  const { host, index, root } = await fixture(t, { extractPdf: async (name) => ({ pages: /\.xlsx$/.test(name) ? SHEETS : PAGES }) });
  await fs.writeFile(path.join(root, 'Budget.xlsx'), 'PK (only the page reads it)');
  await index.build();
  const read = await host.read('Budget.xlsx');
  assert.equal(read.content, `${SHEETS[0]}\n\n${SHEETS[1]}`);
  assert.equal(await host.pageOf('Budget.xlsx', 5), 2, 'a line on the second sheet cites the second sheet');
  assert.equal((await index.searchPassages('Rent', 8))[0]?.path, 'Budget.xlsx');
  await assert.rejects(host.apply({ path: 'Budget.xlsx', old_hash: 'a', exists: true, editor_revision: null, new_text: 'b', new_hash: 'c' }), /never changes one/);
});
