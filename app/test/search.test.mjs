/*
 * Retrieval.
 *
 * The substring scan this replaces could only be wrong about *speed* — it returned every
 * note containing a query word, in an order that barely meant anything. A ranker can be
 * wrong about the answer, so what is tested here is ordering: which note comes first, and
 * why. Each test states a preference a person would have and asserts the ranking agrees.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tokenize, indexText, score, excerpt } = require('../src/main/search.js');

/** A corpus as `{path: text}`, indexed the way the vault index stores it. */
const corpus = (docs) =>
  new Map(Object.entries(docs).map(([path, text]) => [path, indexText(text)]));

const ranked = (query, docs, options) => score(query, corpus(docs), options).map((r) => r.path);

// --- tokenizing ------------------------------------------------------------------------------

test('a word is what a reader would call one', () => {
  assert.deepEqual(tokenize("it's well-known"), ["it's", 'well-known']);
});

test('punctuation and single letters are not terms', () => {
  assert.deepEqual(tokenize('a — b! the, end.'), ['the', 'end']);
});

test('tokenizing is case-insensitive and unicode-aware', () => {
  assert.deepEqual(tokenize('Möglichkeit ACCUMULATION'), ['möglichkeit', 'accumulation']);
});

// --- what makes one note beat another -----------------------------------------------------------

test('a rare word outweighs a common one', () => {
  // Every note says "the"; one says "enclosure". A count-based scan would rank by how many
  // query words appear at all and could put the wrong note first.
  const docs = {
    'common.md': 'the the the the the the the the',
    'rare.md': 'the enclosure',
    'filler.md': 'the the the',
  };
  assert.equal(ranked('the enclosure', docs)[0], 'rare.md');
});

test('a long note is not a better match for saying a word twice', () => {
  const short = 'accumulation of capital';
  const long = `accumulation ${'padding words here '.repeat(60)} accumulation`;
  assert.equal(ranked('accumulation', { 'short.md': short, 'long.md': long })[0], 'short.md');
});

test('a note that matches more of the query wins', () => {
  const docs = {
    'one.md': 'primitive '.repeat(8),
    'both.md': 'primitive accumulation',
  };
  assert.equal(ranked('primitive accumulation', docs)[0], 'both.md');
});

test('the title counts for more than the body', () => {
  const docs = {
    'Primitive accumulation.md': 'a short note',
    'other.md': 'primitive accumulation primitive accumulation primitive accumulation',
  };
  const titleOf = (p) => p.replace(/\.md$/, '');
  assert.equal(ranked('primitive accumulation', docs, { titleOf })[0],
    'Primitive accumulation.md');
});

test('the title boost is proportional, not a flat win', () => {
  // One word of a long title should not beat a note that is genuinely about both words.
  const docs = {
    'accumulation and other subjects entirely.md': 'unrelated text',
    'both.md': 'primitive accumulation, discussed at length: primitive accumulation',
  };
  const titleOf = (p) => p.replace(/\.md$/, '');
  assert.equal(ranked('primitive accumulation', docs, { titleOf })[0], 'both.md');
});

// --- what comes back at all ------------------------------------------------------------------------

test('notes with no query term are not returned', () => {
  const docs = { 'hit.md': 'enclosure', 'miss.md': 'something else entirely' };
  assert.deepEqual(ranked('enclosure', docs), ['hit.md']);
});

test('an empty query returns nothing rather than everything', () => {
  assert.deepEqual(ranked('', { 'a.md': 'text' }), []);
  assert.deepEqual(ranked('   ', { 'a.md': 'text' }), []);
});

test('an empty vault returns nothing rather than throwing', () => {
  assert.deepEqual(score('anything', new Map()), []);
});

test('a term in every note still ranks rather than scoring zero', () => {
  // The classic idf trap: df == N makes the naive formula log(1) = 0 and the query returns
  // nothing at all, which for a one-word query is indistinguishable from a broken index.
  const docs = { 'a.md': 'capital capital', 'b.md': 'capital' };
  assert.equal(ranked('capital', docs).length, 2);
  assert.equal(ranked('capital', docs)[0], 'a.md');
});

test('the matched terms come back, for the excerpt to centre on', () => {
  const [hit] = score('enclosure common', corpus({ 'a.md': 'enclosure and common land' }));
  assert.deepEqual([...hit.terms].sort(), ['common', 'enclosure']);
});

// --- excerpts --------------------------------------------------------------------------------------

test('the excerpt centres on the densest run of matches, not the first', () => {
  const text = `enclosure${' filler'.repeat(80)}. The enclosure of common land was the act.`;
  const out = excerpt(text, ['enclosure', 'common'], 120);
  assert.ok(out.includes('common land'), `centred on the wrong match: ${out}`);
});

test('an excerpt with no match is just the opening', () => {
  assert.equal(excerpt('some text here', [], 8), 'some tex');
});

test('the excerpt is bounded', () => {
  assert.ok(excerpt('word '.repeat(500), ['word'], 200).length <= 200);
});

test('a note becomes verbatim passages: paragraphs merged to ~1,000 characters, long ones cut at sentences', async () => {
  const { passages } = await import('../src/main/search.js').then(m => m.default || m);
  const para = n => `Paragraph ${n}. ` + 'A sentence about the working day. '.repeat(8);
  const long = 'A long paragraph. ' + 'It keeps going with more sentences. '.repeat(100);
  const content = [para(1), para(2), para(3), para(4), long, para(5)].join('\n\n');
  const spans = passages(content);
  assert.ok(spans.every(([s, e]) => e - s <= 1600), 'no passage far over its size');
  assert.equal(spans.map(([s, e]) => content.slice(s, e)).join('').replace(/\s+/g, ''), content.replace(/\s+/g, ''), 'passages cover the note, verbatim');
  assert.ok(spans.length >= 5);
});

test('passages are ranked with the whole vault\'s word statistics and their note\'s title', async () => {
  const { rankPassages, indexText } = await import('../src/main/search.js').then(m => m.default || m);
  const docs = new Map([['a.md', indexText('common words here and there')], ['b.md', indexText('common words')], ['Kollontai speech.md', indexText('')]]);
  const candidates = [
    { path: 'a.md', content: 'Common words about nothing.\n\nThe congress heard a speech on prostitution.' },
    { path: 'Kollontai speech.md', content: 'Common words.\n\nShe spoke at the congress.' },
  ];
  const ranked = rankPassages('What did Kollontai say at the congress?', candidates, docs, { titleOf: p => p.replace(/\.md$/, '') });
  assert.equal(ranked[0].path, 'Kollontai speech.md');                     // the title names her; the text does not
  assert.match(candidates[1].content.slice(ranked[0].start, ranked[0].end), /She spoke at the congress\.$/);   // short paragraphs merge
});

test('Chinese and Japanese: a word inside an unspaced sentence is found', () => {
  const docs = corpus({
    'capital.md': '資本の蓄積と剰余価値の生産について',
    'other.md': '労働者の生活について',
  });
  const ranked = score('剰余価値', docs);
  assert.equal(ranked[0]?.path, 'capital.md');
  assert.equal(ranked.length, 1);
  // The excerpt finds the word too: its pairs are plain substrings of the text.
  assert.match(excerpt('序文。資本の蓄積と剰余価値の生産', tokenize('剰余価値')), /剰余価値/);
});

test('accented words stay whole, and mixed Latin and CJK text splits at the script change', () => {
  assert.deepEqual(tokenize('Über révolution'), ['über', 'révolution']);
  assert.deepEqual(tokenize('Marx的'), ['marx', '的']);
});

test('Search notes picks out accented and CJK words, not their ASCII fragments', async () => {
  const { words } = await import('../src/renderer/js/vaultSearch.js');
  assert.deepEqual(words('Über die révolution 剰余価値 a'), ['über', 'die', 'révolution', '剰余価値']);
});

test('Search notes shows a passage as prose, without markdown marks', async () => {
  const { plain } = await import('../src/renderer/js/vaultSearch.js');
  assert.equal(plain('carries **bold**, *italic* and `code`.\n## A heading\n- [ ] See [[Reading list]]'), 'carries bold, italic and code. A heading See Reading list');
  assert.equal(plain('2 * 3 = 6 in snake_case'), '2 * 3 = 6 in snake_case');
});
