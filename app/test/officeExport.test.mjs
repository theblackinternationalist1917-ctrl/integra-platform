/*
 * The office editors' own export formats and the spreadsheet's new Home tools: OpenFormula and
 * OpenDocument spreadsheets (sheetOds.js), PowerPoint and OpenDocument presentations (deckPptx.js,
 * deckOdp.js), a note made into slides (deckInsert.js), and text colour, fill, wrapping and merged
 * cells written into an Excel file (sheetStyles.js, sheetXlsxWrite.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { unzipSync, strFromU8 } from 'fflate';
import { Parts } from '../src/renderer/js/docxZip.js';
import { readWorkbook } from '../src/renderer/js/sheetXlsx.js';
import { writeWorkbook } from '../src/renderer/js/sheetXlsxWrite.js';
import { key } from '../src/renderer/js/sheetBook.js';
import { openFormula, odsWorkbook } from '../src/renderer/js/sheetOds.js';
import { pptxDeck } from '../src/renderer/js/deckPptx.js';
import { odpDeck } from '../src/renderer/js/deckOdp.js';
import { noteSlides } from '../src/renderer/js/deckInsert.js';
import { newDeck, textBox } from '../src/renderer/js/deckModel.js';
import { excelLikeWorkbook } from './xlsxFixture.mjs';

const parseXml = (t) => new DOMParser().parseFromString(t, 'application/xml');
const io = { parseXml, serializeXml: (d) => new XMLSerializer().serializeToString(d) };
const open = (bytes) => { const book = readWorkbook(new Parts(bytes, { required: '[Content_Types].xml', kind: 'a spreadsheet' }), parseXml); book.recalc(); return book; };
const wellFormed = (xml) => { let bad = null; new DOMParser({ onError: (level, msg) => { if (level !== 'warning') bad = msg; } }).parseFromString(xml, 'text/xml'); return bad; };

test('formulas become OpenFormula, and what cannot be said for certain is left out', () => {
  assert.equal(openFormula('SUM(B2:B4)'), 'of:=SUM([.B2:.B4])');
  assert.equal(openFormula('Rates!A1*2'), "of:=[$'Rates'.A1]*2");
  assert.equal(openFormula('IF(A1>0,"a,b",TRUE)'), 'of:=IF([.A1]>0;"a,b";TRUE)');
  assert.equal(openFormula('Total*2'), null); // a defined name
  assert.equal(openFormula('SUM(A:A)'), null); // a whole column
});

test('a workbook as .ods: the package, every sheet, values, formulas, formats', () => {
  const zip = unzipSync(odsWorkbook(open(excelLikeWorkbook())));
  assert.equal(Object.keys(zip)[0], 'mimetype');
  assert.equal(strFromU8(zip.mimetype), 'application/vnd.oasis.opendocument.spreadsheet');
  const content = strFromU8(zip['content.xml']);
  assert.equal(wellFormed(content), null);
  assert.match(content, /table:name="Budget"/);
  assert.match(content, /table:name="Rates"/);
  assert.match(content, /table:formula="of:=SUM\(\[\.B3:\.B5\]\)" office:value-type="float"/);
  assert.match(content, /<number:currency-style|<number:number-style/);
  assert.match(content, /office:value-type="percentage"/);
  assert.match(content, /table:number-columns-spanned="5"/);
});

test('text colour, fill, wrapping and a new merge are written into the Excel file', () => {
  const book = open(excelLikeWorkbook());
  const [sheet] = book.sheets;
  const s = book.styles.derive(0, { color: '#c00000' });
  const s2 = book.styles.derive(s, { fill: '#fff2cc' });
  const s3 = book.styles.derive(s2, { wrap: true });
  assert.deepEqual([book.styles.xf(s3).color, book.styles.xf(s3).fill, book.styles.xf(s3).wrap], ['#c00000', '#fff2cc', true]);
  sheet.cells.set(key(8, 0), { v: 'note', s: s3 });
  sheet.merges.push({ r1: 8, c1: 0, r2: 8, c2: 2 });
  sheet.changed = true;
  const again = open(writeWorkbook(book, io));
  const look = again.styles.xf(again.sheets[0].cells.get(key(8, 0)).s);
  assert.deepEqual([look.color, look.fill, look.wrap], ['#c00000', '#fff2cc', true]);
  assert.ok(again.sheets[0].merges.some((m) => m.r1 === 8 && m.c1 === 0 && m.c2 === 2));
});

test('a merge in a sheet that had none goes where the schema puts mergeCells', () => {
  const book = open(excelLikeWorkbook());
  const rates = book.sheets[1];
  rates.merges.length = 0;
  rates.merges.push({ r1: 0, c1: 0, r2: 0, c2: 1 });
  rates.changed = true;
  const zip = unzipSync(writeWorkbook(book, io));
  const xml = strFromU8(zip[rates.part]);
  assert.match(xml, /<\/sheetData>(?:(?!<pageMargins)[\s\S])*<mergeCells count="1"><mergeCell ref="A1:B1"\/><\/mergeCells>/);
});

const deck = () => {
  const d = newDeck('Field notes');
  d.slides[0].notes = 'Say hello';
  d.slides.push({ id: 'b', background: '#1f2a36', notes: '', elements: [
    textBox('body', 80, 175, 700, 400, { paras: [{ runs: [{ text: 'First', b: true }] }, { runs: [{ text: 'Second', color: '#c8102e' }] }] }),
    { id: 's', type: 'shape', shape: 'rect', x: 10, y: 10, w: 100, h: 50, fill: null, stroke: '#000000', radius: 12 },
    { id: 'l', type: 'shape', shape: 'line', x: 10, y: 100, w: 300, h: 4, fill: null, stroke: null, radius: 0 },
  ] });
  return d;
};

test('a deck as .pptx: every part well formed, slides, shapes, bullets and notes', async () => {
  const zip = unzipSync(await pptxDeck(deck(), async () => null));
  for (const [name, bytes] of Object.entries(zip)) if (/\.(xml|rels)$/.test(name)) assert.equal(wellFormed(strFromU8(bytes)), null, name);
  const types = strFromU8(zip['[Content_Types].xml']);
  for (const part of ['/ppt/slides/slide1.xml', '/ppt/slides/slide2.xml', '/ppt/notesSlides/notesSlide1.xml', '/ppt/notesMasters/notesMaster1.xml']) assert.ok(types.includes(part), part);
  const two = strFromU8(zip['ppt/slides/slide2.xml']);
  assert.match(two, /<a:srgbClr val="1F2A36"\/>/);
  assert.match(two, /<a:buChar char="•"\/>/);
  assert.match(two, /b="1"[^>]*>.*<a:t>First<\/a:t>/);
  assert.match(two, /prst="roundRect"/);
  assert.match(two, /prst="line"/);
  assert.match(strFromU8(zip['ppt/notesSlides/notesSlide1.xml']), /Say hello/);
  assert.match(strFromU8(zip['ppt/presentation.xml']), /<p:sldSz cx="12192000" cy="6858000"\/>/);
});

test('a deck as .odp: pages, text, shapes and notes, well formed', async () => {
  const zip = unzipSync(await odpDeck(deck(), async () => null));
  assert.equal(Object.keys(zip)[0], 'mimetype');
  const content = strFromU8(zip['content.xml']);
  assert.equal(wellFormed(content), null);
  assert.equal((content.match(/<draw:page /g) || []).length, 2);
  assert.match(content, /draw:corner-radius=/);
  assert.match(content, /<draw:line /);
  assert.match(content, /<presentation:notes>.*Say hello/);
  assert.equal(wellFormed(strFromU8(zip['styles.xml'])), null);
});

test('a note becomes slides: headings as titles, lines as the body, notes kept', () => {
  const slides = noteSlides('# Plan\n\n- Gather\n- **Sort**\n\nNote:\nSay it slowly\n\n---\n\nJust words\n');
  assert.equal(slides.length, 2);
  assert.equal(slides[0].elements[0].role, 'title');
  assert.equal(slides[0].elements[0].paras[0].runs[0].text, 'Plan');
  assert.deepEqual(slides[0].elements[1].paras.map((p) => p.runs[0].text), ['Gather', 'Sort']);
  assert.equal(slides[0].notes, 'Say it slowly');
  assert.equal(slides[1].elements[0].role, 'body');
});
