/*
 * The Word editor's ribbon on the document's XML (docxFormat.js, docxInsert.js): each command
 * writes what Word writes, in schema order, over exactly the text selected, and adds the parts a
 * list, a picture or a link needs without changing what is there.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { W, layout, paragraphs } from '../src/renderer/js/docxModel.js';
import { formatRuns, clearRuns, changeCase, align, lineSpacing, indent, setList, listOf, breakBefore, setPage, pageOf } from '../src/renderer/js/docxFormat.js';
import { listId, listKind, insertTable, insertPicture, wrapLink } from '../src/renderer/js/docxInsert.js';
import { runsIn } from '../src/renderer/js/docxFormat.js';

globalThis.DOMParser = DOMParser;
const NS = `xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const docOf = (body) => new DOMParser().parseFromString(`<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`, 'text/xml');
const xml = (node) => new XMLSerializer().serializeToString(node).replace(/ xmlns:(w|r)="[^"]*"/g, '');
const first = (doc) => paragraphs(doc)[0];

/** A stand-in for docxZip's Parts: names to text or bytes. */
function partsOf(files = {}) {
  const map = new Map(Object.entries(files));
  return { has: (n) => map.has(n), text: (n) => (typeof map.get(n) === 'string' ? map.get(n) : null), set: (n, v) => map.set(n, v), map };
}

test('character formatting lands on exactly the selected text, in schema order, keeping what was there', () => {
  const doc = docOf('<w:p><w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t>Hello world</w:t></w:r></w:p>');
  const p = first(doc);
  formatRuns(p, 6, 11, { font: 'Georgia', size: 14, color: '#c00000', highlight: 'yellow', vertAlign: 'superscript' });
  assert.equal(layout(p).text, 'Hello world');
  assert.equal(xml(p), '<w:p><w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">Hello </w:t></w:r>'
    + '<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia" w:eastAsia="Georgia"/><w:b/><w:color w:val="C00000"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:highlight w:val="yellow"/><w:u w:val="single"/><w:vertAlign w:val="superscript"/></w:rPr><w:t xml:space="preserve">world</w:t></w:r></w:p>');
  formatRuns(p, 6, 11, { grow: 1 });
  assert.match(xml(p), /<w:sz w:val="30"\/><w:szCs w:val="30"\/>/);
  clearRuns(p, 0, 11);
  assert.equal(xml(p).includes('rPr'), false, 'Clear Formatting removes the run properties');
});

test('change case keeps the runs and their formatting', () => {
  const doc = docOf('<w:p><w:r><w:t>the quick </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>brown fox. jumps</w:t></w:r></w:p>');
  const p = first(doc);
  changeCase(p, 0, layout(p).text.length, 'title');
  assert.equal(layout(p).text, 'The Quick Brown Fox. Jumps');
  changeCase(p, 0, layout(p).text.length, 'sentence');
  assert.equal(layout(p).text, 'The quick brown fox. Jumps');
  assert.match(xml(p), /<w:b\/><\/w:rPr><w:t>brown fox\. Jumps/);
});

test('paragraph formatting: alignment, line spacing, indent (a list item changes level instead), page break before', () => {
  const doc = docOf('<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:spacing w:after="160"/><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>');
  const p = first(doc);
  align(p, 'center');
  lineSpacing(p, 1.5);
  indent(p, 1);
  breakBefore(p);
  assert.equal(xml(p.firstChild), '<w:pPr><w:pStyle w:val="Heading1"/><w:pageBreakBefore/><w:spacing w:after="160" w:line="360" w:lineRule="auto"/><w:ind w:left="720"/><w:jc w:val="center"/><w:rPr><w:b/></w:rPr></w:pPr>');
  indent(p, -1);
  assert.doesNotMatch(xml(p), /w:ind/);
  setList(p, '3');
  indent(p, 1);
  assert.match(xml(p), /<w:numPr><w:ilvl w:val="1"\/><w:numId w:val="3"\/><\/w:numPr>/);
  assert.equal(listOf(p), '3');
});

test('lists: numbering.xml is made with its relationship and content type, and each kind is told apart', () => {
  const parts = partsOf({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/styles" Target="styles.xml"/></Relationships>',
  });
  const bullets = listId(parts, 'bullet'), numbers = listId(parts, 'number');
  assert.equal(bullets, '1');
  assert.equal(numbers, '2');
  assert.equal(listKind(parts, bullets), 'bullet');
  assert.equal(listKind(parts, numbers), 'number');
  const numbering = parts.text('word/numbering.xml');
  assert.ok(numbering.indexOf('<w:num ') > numbering.lastIndexOf('<w:abstractNum '), 'every abstractNum before any num');
  assert.ok(new DOMParser().parseFromString(numbering, 'text/xml').documentElement);
  assert.match(parts.text('word/_rels/document.xml.rels'), /Id="rId2" Type="[^"]+\/numbering" Target="numbering.xml"/);
  assert.match(parts.text('[Content_Types].xml'), /PartName="\/word\/numbering.xml"/);
});

test('lists: an empty <w:numbering/> opens up, and a commented-out list does not take an id', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const parts = partsOf({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
    'word/numbering.xml': `<?xml version="1.0"?><w:numbering xmlns:w="${W}"/>`,
  });
  assert.equal(listId(parts, 'bullet'), '1');
  parts.set('word/numbering.xml', parts.text('word/numbering.xml').replace('<w:num ', '<!-- <w:num w:numId="50"/> --><w:num '));
  assert.equal(listId(parts, 'number'), '2');
  assert.equal(listKind(parts, '2'), 'number');
  const numbering = parts.text('word/numbering.xml');
  assert.ok(numbering.indexOf('<w:num w:numId="1"') > numbering.lastIndexOf('<w:abstractNum '), 'every abstractNum before any num');
  assert.equal(new DOMParser().parseFromString(numbering, 'text/xml').getElementsByTagName('parsererror').length, 0);
});

test('a table goes after the paragraph with one to carry on typing in, sized to the page', () => {
  const doc = docOf('<w:p><w:r><w:t>Before</w:t></w:r></w:p>');
  const cell = insertTable(first(doc), 2, 3);
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  assert.deepEqual(Array.from(body.childNodes).map((n) => n.localName), ['p', 'tbl', 'p', 'sectPr']);
  assert.equal(doc.getElementsByTagNameNS(W, 'tr').length, 2);
  assert.equal(doc.getElementsByTagNameNS(W, 'tc').length, 6);
  assert.match(xml(doc.getElementsByTagNameNS(W, 'tblGrid')[0]), /<w:gridCol w:w="3120"\/>/);
  assert.equal(cell.parentNode.localName, 'tc');
});

test('a picture is stored in media with its relationship, inline at the caret, scaled to the text width', () => {
  const doc = docOf('<w:p><w:r><w:t>ab</w:t></w:r></w:p>');
  const parts = partsOf({ '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>', 'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>' });
  insertPicture(parts, first(doc), 1, { bytes: new Uint8Array([1, 2]), ext: 'png', width: 1248, height: 624, name: 'chart.png' });
  assert.equal(layout(first(doc)).text, 'a￼b');
  assert.ok(parts.map.has('word/media/image1.png'));
  assert.match(parts.text('[Content_Types].xml'), /Extension="png" ContentType="image\/png"/);
  assert.match(xml(doc), /<wp:extent cx="5943600" cy="2971800"\/>/, '6.5 inches wide, the text width, half as tall');
  assert.match(xml(doc), /r:embed="rId1"/);
});

test('a link wraps the selected runs, with an external relationship; page setup turns and resizes the page', () => {
  const doc = docOf('<w:p><w:r><w:t>see the site</w:t></w:r></w:p>');
  const parts = partsOf({ 'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>' });
  const p = first(doc);
  wrapLink(parts, runsIn(p, 4, 12), 'https://example.org/?a=1&b=2');
  assert.equal(layout(p).text, 'see the site');
  assert.match(xml(p), /<w:hyperlink r:id="rId1"><w:r><w:t xml:space="preserve">the site<\/w:t><\/w:r><\/w:hyperlink>/);
  assert.match(parts.text('word/_rels/document.xml.rels'), /Target="https:\/\/example.org\/\?a=1&amp;b=2" TargetMode="External"/);
  setPage(doc, { landscape: true, size: 'A4', margins: 'Narrow' });
  assert.deepEqual(pageOf(doc), { w: 16838, h: 11906, landscape: true, top: 720, left: 720 });
  assert.match(xml(doc), /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/><w:pgMar w:top="720"/);
});
