/*
 * The spreadsheet's .xlsx files (sheetXlsx.js, sheetXlsxWrite.js, sheetStyles.js): an Excel-made
 * workbook reads as Excel shows it, and saving rewrites only what changed — untouched parts and
 * untouched cells go back byte for byte, dependent formulas carry their new values, and ranges
 * outside the cell data follow inserted rows. Also the blank files "New" makes (officeBlank.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { Parts } from '../src/renderer/js/docxZip.js';
import { readWorkbook } from '../src/renderer/js/sheetXlsx.js';
import { writeWorkbook } from '../src/renderer/js/sheetXlsxWrite.js';
import { key, apply, typed, shown, inputOf, restructureBook, Sheet } from '../src/renderer/js/sheetBook.js';
import { parseAddress } from '../src/renderer/js/sheetFormula.js';
import { blankXlsx, blankDocx } from '../src/renderer/js/officeBlank.js';
import { readStyles } from '../src/renderer/js/docxModel.js';
import { excelLikeWorkbook, SHEET2 } from './xlsxFixture.mjs';

const parseXml = (t) => new DOMParser().parseFromString(t, 'application/xml');
const io = { parseXml, serializeXml: (d) => new XMLSerializer().serializeToString(d) };
const partsOf = (bytes) => new Parts(bytes, { required: '[Content_Types].xml', kind: 'a spreadsheet' });
const open = (bytes) => { const book = readWorkbook(partsOf(bytes), parseXml); book.recalc(); return book; };
const at = (book, a, si = 0) => { const { r, c } = parseAddress(a); return { sheet: book.sheets[si], k: key(r, c) }; };
const show = (book, a, si = 0) => { const { sheet, k } = at(book, a, si); return shown(book, sheet, k)?.text; };
const type = (book, a, input, si = 0) => { const { sheet, k } = at(book, a, si); apply(book, [[si, k, typed(book, sheet.cells.get(k), input)]]); book.recalc(); };

test('an Excel-made workbook reads as Excel shows it', () => {
  const book = open(excelLikeWorkbook());
  assert.deepEqual(book.sheets.map((s) => s.name), ['Budget', 'Rates']);
  assert.equal(show(book, 'A1'), 'Household budget — October', 'rich-text runs joined, the phonetic guide left out');
  assert.equal(show(book, 'B3'), '$1,200.00');
  assert.equal(show(book, 'D4'), '108%');
  assert.equal(inputOf(book, at(book, 'D5').sheet, at(book, 'D5').k), '=C5/B5', 'a shared formula, moved to its cell');
  assert.equal(show(book, 'E3'), '10 Oct');
  assert.equal(show(book, 'B7'), '$87.50', 'another sheet by name');
  assert.equal(show(book, 'D7'), '0.9', 'a defined name');
  assert.equal(show(book, 'C7'), '123.45');
  assert.ok(shown(book, at(book, 'C7').sheet, at(book, 'C7').k).estimated);
  assert.ok(shown(book, at(book, 'A1').sheet, at(book, 'A1').k).xf.bold);
  assert.deepEqual(book.sheets[0].merges, [{ r1: 0, c1: 0, r2: 0, c2: 4 }]);
  assert.equal(book.sheets[0].widths.get(0), 18.7109375);
});

test('saving an edit rewrites only that sheet, keeps untouched cells as they were, and updates what depends on it', () => {
  const book = open(excelLikeWorkbook());
  type(book, 'B3', '1300');
  const before = partsOf(excelLikeWorkbook()), after = partsOf(writeWorkbook(book, io));
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'docProps/app.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet2.xml', 'xl/sharedStrings.xml', 'xl/styles.xml']) {
    assert.equal(after.text(name), before.text(name), `${name} is untouched`);
  }
  const xml = after.text('xl/worksheets/sheet1.xml');
  assert.match(xml, /<c r="B3" s="2"><v>1300<\/v><\/c>/);
  assert.match(xml, /<c r="B6" s="2"><f>SUM\(B3:B5\)<\/f><v>1850<\/v><\/c>/, 'a dependent formula carries its new value');
  assert.match(xml, /<c r="D4" s="3"><f t="shared" ref="D4:D5" si="0">C4\/B4<\/f><v>1.08<\/v><\/c>/, 'an untouched shared formula is kept as written');
  assert.match(xml, /<c r="C7"><f>_xlfn\.FORECAST\.LINEAR\(4,B3:B5,C3:C5\)<\/f><v>123\.45<\/v><\/c>/, 'a formula Integra cannot work out keeps its saved value');
  assert.match(xml, /<row r="1" ht="21" customHeight="1" x14ac:dyDescent="0.35">/);
  assert.match(xml, /<conditionalFormatting sqref="D3:D6">/);
  assert.match(after.text('xl/workbook.xml'), /<calcPr calcId="191029" fullCalcOnLoad="1"\/>/);
  const again = open(writeWorkbook(open(writeWorkbook(book, io)), io));
  assert.equal(show(again, 'B6'), '$1,850.00');
});

test('inserting rows moves the cells, the merge, conditional formats and the selection, and expands shared formulas', () => {
  const book = open(excelLikeWorkbook());
  restructureBook(book, 0, 'r', 2, 1);
  book.recalc();
  const xml = partsOf(writeWorkbook(book, io)).text('xl/worksheets/sheet1.xml');
  assert.match(xml, /<conditionalFormatting sqref="D4:D7">/);
  assert.match(xml, /<selection activeCell="B7" sqref="B7"\/>/);
  assert.match(xml, /<c r="B7" s="2"><f>SUM\(B4:B6\)<\/f><v>1750<\/v><\/c>/);
  assert.match(xml, /<c r="D6" s="3"><f>C6\/B6<\/f><v>0.6<\/v><\/c>/, 'a shared formula, written out where its group moved');
  assert.doesNotMatch(xml, /t="shared"/);
  assert.match(xml, /<c r="A4" t="s"><v>5<\/v><\/c>/, 'an untouched cell keeps its XML at its new address');
  const back = open(writeWorkbook(book, io));
  assert.equal(show(back, 'D8'), '0.9');
  assert.equal(show(back, 'B8'), '$87.50');
});

test('bold and a number format add styles without changing any style other cells share', () => {
  const book = open(excelLikeWorkbook());
  const { sheet, k } = at(book, 'B3');
  const s = book.styles.derive(sheet.cells.get(k).s, { bold: true });
  assert.equal(book.styles.derive(sheet.cells.get(k).s, { bold: true }), s, 'the same change gives the same style');
  apply(book, [[0, k, { ...sheet.cells.get(k), s, raw: null }]]);
  book.recalc();
  assert.ok(shown(book, sheet, k).xf.bold);
  assert.equal(show(book, 'B3'), '$1,200.00');
  assert.equal(show(book, 'B4'), '$400.00');
  assert.ok(!shown(book, sheet, key(3, 1)).xf.bold);
  const pct = book.styles.derive(0, { numFmt: '0.0%' });
  assert.equal(book.styles.xf(pct).numFmt, '0.0%');
  const back = open(writeWorkbook(book, io));
  assert.ok(shown(back, back.sheets[0], key(2, 1)).xf.bold);
});

test('sheets added, renamed and deleted keep the package consistent', () => {
  const book = open(excelLikeWorkbook());
  const sheet = new Sheet('Notes');
  sheet.changed = true;
  book.sheets.push(sheet);
  type(book, 'A1', 'hello', 2);
  book.sheets.splice(1, 1); // Rates goes
  const parts = partsOf(writeWorkbook(book, io));
  // Every worksheet the package declares is there, and every one there is declared.
  const declared = [...parts.text('[Content_Types].xml').matchAll(/PartName="\/(xl\/worksheets\/[^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(declared, parts.names.filter((n) => n.startsWith('xl/worksheets/')).sort());
  assert.equal(declared.length, 2);
  assert.doesNotMatch(parts.text('xl/worksheets/' + declared.find((n) => !n.endsWith('sheet1.xml')).split('/').pop()), /Rate/, 'the deleted sheet\'s data is gone');
  const back = open(parts.zip());
  assert.deepEqual(back.sheets.map((s) => s.name), ['Budget', 'Notes']);
  assert.equal(show(back, 'A1', 1), 'hello');
  assert.equal(show(back, 'B7'), '#REF!', 'a reference to the deleted sheet');
});

test('a new spreadsheet and a new document open as what they are', () => {
  const book = open(blankXlsx());
  assert.deepEqual(book.sheets.map((s) => s.name), ['Sheet1']);
  type(book, 'A1', '2');
  type(book, 'A2', '=A1*21');
  assert.equal(show(open(writeWorkbook(book, io)), 'A2'), '42');
  const doc = new Parts(blankDocx());
  assert.match(doc.text('word/document.xml'), /<w:body><w:p\/>/);
  const styles = readStyles(parseXml(doc.text('word/styles.xml')));
  assert.deepEqual(styles.list.map((s) => s.name), ['Normal', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3', 'Quote']);
  assert.equal(styles.defaultId, 'Normal');
});

test('legal XML that patterns used to misread: CDATA, comments, ">" in attributes, single quotes, an empty value', () => {
  // The same Rates sheet, written the way other programs may write it.
  const tricky = SHEET2.replace(/<sheetData>[\s\S]*<\/sheetData>/, '<sheetData>'
    + '<!-- <row r="9"><c r="Z9"><v>99</v></c></row> -->'
    + "<row r='1' ht='20' customHeight='1'><c r='A1' t='inlineStr'><is><t><![CDATA[a < b & c]]></t></is></c>"
    + '<c r="B1" t="str" note="x>y"><v>tab_x0009_here</v></c></row>'
    + '<row r="2"><c r="A2"><v/></c><c r="B2"><v>2</v></c></row>'
    + "</sheetData><conditionalFormatting sqref='B1:B2'><cfRule type=\"cellIs\" dxfId=\"0\" priority=\"1\" operator=\"greaterThan\"><formula>1</formula></cfRule></conditionalFormatting>");
  const book = open(excelLikeWorkbook({ sheet2: tricky }));
  const rates = book.sheets[1];
  assert.equal(show(book, 'A1', 1), 'a < b & c', 'CDATA is text, not markup');
  assert.equal(show(book, 'B1', 1), 'tab\there', 'a ">" inside an attribute does not end the tag');
  assert.ok(!rates.cells.has(at(book, 'Z9', 1).k), 'a commented-out cell is not a cell');
  assert.ok(!rates.cells.has(at(book, 'A2', 1).k), 'an empty <v/> is no value, not zero');
  assert.match(rates.rows.get(0), /ht="20"/);

  restructureBook(book, 1, 'r', 0, 1);
  book.recalc();
  const xml = partsOf(writeWorkbook(book, io)).text('xl/worksheets/sheet2.xml');
  assert.match(xml, /<c r="A2" t="inlineStr"><is><t><!\[CDATA\[a < b & c\]\]><\/t><\/is><\/c>/, 'a single-quoted address moves, the rest of the cell kept as it was');
  assert.match(xml, /<conditionalFormatting sqref="B2:B3">/);
  assert.match(xml, /<dimension ref="A1:B3"\/>/);
  const back = open(writeWorkbook(book, io));
  assert.equal(show(back, 'A2', 1), 'a < b & c');
  assert.equal(show(back, 'B3', 1), '2');
});
