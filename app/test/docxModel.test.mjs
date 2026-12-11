/*
 * The Word editor's model (docxModel.js): edits land in the file's own XML, keep the runs'
 * formatting, carry what they do not understand through untouched, and keep the order Word's
 * schema demands.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import {
  W, TAB, ATOM, layout, paragraphs, replaceText, splitParagraph, mergeParagraphs, deleteAcross, insertInline, setMark, setStyle, styleOf, readStyles, tagged, serialize,
} from '../src/renderer/js/docxModel.js';

const NS = `xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`;
const docOf = (body) => new DOMParser().parseFromString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`, 'text/xml');
const xml = (node) => new XMLSerializer().serializeToString(node).replace(/ xmlns:w(14)?="[^"]*"/g, '');
const first = (doc) => paragraphs(doc)[0];

test('a paragraph reads as text and one unit per inline thing; fields and tracked deletions are not shown', () => {
  const doc = docOf(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
    <w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> world</w:t></w:r>
    <w:hyperlink><w:r><w:t>link</w:t></w:r></w:hyperlink>
    <w:del><w:r><w:delText>gone</w:delText></w:r></w:del>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:br/><w:drawing/><w:footnoteReference w:id="1"/></w:r></w:p>`);
  const { text, ok } = layout(first(doc));
  assert.equal(text, `Hello${TAB} worldlink3\n${ATOM}${ATOM}`);
  assert.ok(ok);
});

test('what cannot be placed makes the paragraph read-only', () => {
  assert.equal(layout(first(docOf('<w:p><w:fldSimple w:instr="DATE"><w:r><w:t>today</w:t></w:r></w:fldSimple></w:p>'))).ok, false);
  assert.equal(layout(first(docOf('<w:p><w:r><w:t>a</w:t><w:br w:type="page"/><w:t>b</w:t></w:r></w:p>'))).ok, false);
  assert.equal(layout(first(docOf('<w:p><w:r><w:t>a</w:t><w:br w:type="page"/></w:r></w:p>'))).ok, true);
});

test('typing goes into the run before it, keeping that run\'s formatting', () => {
  const doc = docOf('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t> plain</w:t></w:r></w:p>');
  const p = first(doc);
  replaceText(p, 4, 4, 'er');
  assert.equal(layout(p).text, 'Bolder plain');
  assert.match(xml(p), /<w:b\/><\/w:rPr><w:t xml:space="preserve">Bolder<\/w:t>/);
  replaceText(p, 0, 0, '>');
  assert.match(xml(p), />&gt;Bolder</);
});

test('a deletion across runs, tabs and pictures removes exactly those units', () => {
  const doc = docOf('<w:p><w:r><w:t>ab</w:t><w:tab/></w:r><w:r><w:drawing/><w:t>cd</w:t></w:r></w:p>');
  const p = first(doc);
  replaceText(p, 1, 5, 'X');
  assert.equal(layout(p).text, 'aXd');
  assert.doesNotMatch(xml(p), /drawing|tab/);
});

test('text typed into an empty paragraph takes the paragraph mark\'s formatting, without its revision marks', () => {
  const doc = docOf('<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="A"/><w:i/></w:rPr></w:pPr></w:p>');
  const p = first(doc);
  replaceText(p, 0, 0, 'new');
  assert.match(xml(p), /<w:r><w:rPr><w:i\/><\/w:rPr><w:t xml:space="preserve">new<\/w:t><\/w:r>/);
});

test('Enter splits runs and links, copies the paragraph\'s formatting, and moves the section break to the new paragraph', () => {
  const doc = docOf(`<w:p w14:paraId="1A"><w:pPr><w:jc w:val="center"/><w:sectPr/></w:pPr>
    <w:hyperlink w:anchor="x"><w:r><w:rPr><w:i/></w:rPr><w:t>abcd</w:t></w:r></w:hyperlink><w:r><w:t>ef</w:t></w:r></w:p>`);
  const p = first(doc);
  const q = splitParagraph(p, 2);
  assert.equal(layout(p).text, 'ab');
  assert.equal(layout(q).text, 'cdef');
  assert.match(xml(q), /^<w:p><w:pPr><w:jc w:val="center"\/><w:sectPr\/><\/w:pPr><w:hyperlink w:anchor="x"><w:r><w:rPr><w:i\/><\/w:rPr><w:t xml:space="preserve">cd/);
  assert.doesNotMatch(xml(p), /sectPr/);
  mergeParagraphs(p, q);
  assert.equal(paragraphs(doc).length, 1);
  assert.equal(layout(p).text, 'abcdef');
  assert.match(xml(p), /sectPr/);
});

test('Enter at the end of a heading starts the style that follows it', () => {
  const styles = readStyles(new DOMParser().parseFromString(`<w:styles xmlns:w="${W}">
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
    <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:next w:val="Normal"/><w:qFormat/></w:style>
    <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:next w:val="Quote"/><w:qFormat/></w:style>
    <w:style w:type="paragraph" w:styleId="Hidden"><w:name w:val="toc 9"/><w:semiHidden/></w:style></w:styles>`, 'text/xml'));
  assert.deepEqual(styles.list.map((s) => s.name), ['Normal', 'Heading 1', 'Quote']);
  const doc = docOf('<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>');
  const q = splitParagraph(first(doc), 5, styles.next);
  assert.equal(styleOf(q), null);
  assert.equal(styleOf(splitParagraph(first(doc), 2, styles.next)), 'Heading1', 'mid-paragraph keeps the style');
});

test('a selection across paragraphs is deleted within one place only', () => {
  const doc = docOf('<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p><w:p><w:r><w:t>three</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>');
  const [a, , c, cell, last] = paragraphs(doc);
  assert.equal(deleteAcross(c, 1, cell, 2), false);
  assert.equal(deleteAcross(c, 1, last, 0), false, 'a table in between');
  assert.ok(deleteAcross(a, 1, c, 2));
  assert.equal(layout(a).text, 'oree');
  assert.equal(paragraphs(doc).length, 3);
});

test('bold over part of a run splits it and writes properties in schema order', () => {
  const doc = docOf('<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>abcdef</w:t></w:r></w:p>');
  const p = first(doc);
  setMark(p, 2, 4, 'bold', true);
  assert.equal(layout(p).text, 'abcdef');
  assert.equal(xml(p).replace(/ xml:space="preserve"/g, ''),
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>ab</w:t></w:r>'
    + '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:sz w:val="24"/></w:rPr><w:t>cd</w:t></w:r>'
    + '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>ef</w:t></w:r></w:p>');
  setMark(p, 0, 6, 'underline', false);
  assert.equal((xml(p).match(/<w:u w:val="none"\/>/g) || []).length, 3);
  setMark(p, 2, 4, 'bold', false);
  assert.match(xml(p), /<w:b w:val="0"\/>/);
});

test('styles are set first in the paragraph properties', () => {
  const doc = docOf('<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>');
  setStyle(first(doc), 'Heading2');
  assert.match(xml(first(doc)), /<w:pPr><w:pStyle w:val="Heading2"\/><w:jc/);
  setStyle(first(doc), null);
  assert.equal(styleOf(first(doc)), null);
});

test('the tagged copy names every paragraph and leaves the document alone; serialising keeps the declaration', () => {
  const source = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document xmlns:w="' + W + '"><w:body><w:p><w:pPr/><w:r><w:t>a</w:t></w:r></w:p><w:p/></w:body></w:document>';
  const doc = new DOMParser().parseFromString(source, 'text/xml');
  const copy = tagged(doc);
  assert.deepEqual(Array.from(copy.getElementsByTagNameNS(W, 'bookmarkStart')).map((b) => b.getAttributeNS(W, 'name')), ['_ixp0', '_ixp1']);
  assert.equal(doc.getElementsByTagNameNS(W, 'bookmarkStart').length, 0);
  assert.equal(serialize(doc, source, XMLSerializer), source);
});

test('tabs and line breaks go into the run at the caret', () => {
  const doc = docOf('<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>abcd</w:t></w:r></w:p>');
  const p = first(doc);
  insertInline(p, 2, 'br');
  insertInline(p, 5, 'tab');
  assert.equal(layout(p).text, `ab\ncd${TAB}`);
  assert.equal((xml(p).match(/<w:r>/g) || []).length, 1, 'still one italic run');
  const empty = docOf('<w:p/>');
  insertInline(first(empty), 0, 'tab');
  assert.equal(layout(first(empty)).text, TAB);
});

test('cutting at the edge of a run leaves no empty runs or properties behind', () => {
  const doc = docOf('<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>After</w:t></w:r><w:r><w:t> more</w:t></w:r></w:p>');
  const p = first(doc);
  setMark(p, 0, 5, 'bold', true);
  assert.doesNotMatch(xml(p), /<w:r\/>|<w:r><\/w:r>/);
  assert.equal((xml(p).match(/<w:r>/g) || []).length, 2);
  setStyle(p, null);
  assert.doesNotMatch(xml(p), /pPr/);
  const q = splitParagraph(p, 0);
  assert.equal(layout(p).text, '');
  assert.equal(layout(q).text, 'After more');
  assert.doesNotMatch(xml(p), /<w:r/);
});

test('Word\'s recorded page breaks are drawn at the nearer paragraph boundary, in the drawn copy only', () => {
  const doc = docOf('<w:p><w:r><w:t>first</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>ab</w:t><w:lastRenderedPageBreak/><w:t>cdefgh</w:t></w:r></w:p>'
    + '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>abcdef</w:t><w:lastRenderedPageBreak/><w:t>gh</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>last</w:t></w:r></w:p>');
  const copy = tagged(doc);
  const breaks = paragraphs(copy).map((p) => p.getElementsByTagNameNS(W, 'pageBreakBefore').length);
  assert.deepEqual(breaks, [0, 1, 0, 1], 'early in the second: before it; late in the third: before the fourth');
  assert.equal(copy.getElementsByTagNameNS(W, 'lastRenderedPageBreak').length, 0);
  assert.equal(doc.getElementsByTagNameNS(W, 'lastRenderedPageBreak').length, 2, 'the document itself is untouched');
  assert.ok(paragraphs(copy).every((p) => layout(p).ok));
});
