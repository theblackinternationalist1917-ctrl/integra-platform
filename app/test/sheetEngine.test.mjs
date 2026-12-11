/*
 * The spreadsheet's engine: formulas read and moved (sheetFormula.js), worked out (sheetCalc.js,
 * sheetFunctions.js), numbers shown (sheetFormat.js), entries read (sheetBook.js), CSV (sheetCsv.js),
 * and a note split into slides (slides.js's splitSlides, which needs no DOM).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, shift, restructure, renameSheet, parseAddress, colName, colIndex } from '../src/renderer/js/sheetFormula.js';
import { Book, Sheet, key, apply, typed, shown, inputOf, readInput, restructureBook } from '../src/renderer/js/sheetBook.js';
import { formatNumber, serialOf, dateOf } from '../src/renderer/js/sheetFormat.js';
import { readCsv, writeCsv, parseCsv, sniff } from '../src/renderer/js/sheetCsv.js';

function bookOf(cells, more = {}) {
  const sheets = [new Sheet('Sheet1'), new Sheet('Other sheet')];
  const book = new Book({ sheets, ...more });
  for (const [at, input, si = 0] of cells) {
    const { r, c } = parseAddress(at);
    apply(book, [[si, key(r, c), typed(book, null, input)]]);
  }
  book.recalc();
  const show = (at, si = 0) => { const { r, c } = parseAddress(at); return shown(book, book.sheets[si], key(r, c))?.text; };
  return { book, show };
}

test('addresses and column letters go both ways', () => {
  assert.equal(colName(0), 'A');
  assert.equal(colName(25), 'Z');
  assert.equal(colName(26), 'AA');
  assert.equal(colName(16383), 'XFD');
  assert.equal(colIndex('XFD'), 16383);
  assert.deepEqual(parseAddress('$B$3'), { r: 2, c: 1 });
  assert.equal(parseAddress('XFE1'), null);
});

test('precedence follows Excel: a leading minus binds tighter than ^, & below arithmetic, comparisons last', () => {
  const { show } = bookOf([['A1', '=-2^2'], ['A2', '=2+3*4'], ['A3', '="a"&1+1'], ['A4', '=1+1=2'], ['A5', '=50%*2'], ['A6', '=2^3^2']]);
  assert.equal(show('A1'), '4');
  assert.equal(show('A2'), '14');
  assert.equal(show('A3'), 'a2');
  assert.equal(show('A4'), 'TRUE');
  assert.equal(show('A5'), '1');
  assert.equal(show('A6'), '64');
  assert.throws(() => parse('SUM(1,'));
  assert.throws(() => parse('"open'));
});

test('functions: aggregates skip text in ranges, lookups, conditions, text and dates', () => {
  const { show } = bookOf([
    ['A1', '10'], ['A2', '20'], ['A3', 'n/a'], ['A4', '30'],
    ['B1', 'apple'], ['B2', 'pear'], ['B3', 'plum'], ['B4', 'apple'],
    ['C1', '=SUM(A1:A4)'], ['C2', '=AVERAGE(A1:A4)'], ['C3', '=COUNT(A1:A4)'], ['C4', '=COUNTA(A1:B4)'],
    ['D1', '=COUNTIF(B1:B4,"apple")'], ['D2', '=SUMIF(B1:B4,"apple",A1:A4)'], ['D3', '=COUNTIFS(A1:A4,">15",B1:B4,"p*")'],
    ['D4', '=VLOOKUP("pear",B1:B4,1,FALSE)'], ['D5', '=INDEX(A1:A4,MATCH("plum",B1:B4,0))'], ['D6', '=XLOOKUP("kiwi",B1:B4,A1:A4,"none")'],
    ['E1', '=IF(A1>5,"big","small")'], ['E2', '=IFERROR(1/0,"oops")'], ['E3', '=IFS(A1>50,"a",A1>5,"b")'], ['E4', '=AND(TRUE,A1>5)'],
    ['E5', '=UPPER(LEFT(B2,2))&LEN(B3)'], ['E6', '=TEXT(0.256,"0.0%")'], ['E7', '=ROUND(2.675,2)'], ['E8', '=SUBSTITUTE("a-b-c","-","+")'],
    ['F1', '=DATE(2026,10,12)'], ['F2', '=YEAR(F1)&"-"&MONTH(F1)'], ['F3', '=TEXT(F1,"mmm d, yyyy")'], ['F4', '=MEDIAN(A1:A4)'],
  ]);
  assert.equal(show('C1'), '60');
  assert.equal(show('C2'), '20');
  assert.equal(show('C3'), '3');
  assert.equal(show('C4'), '8');
  assert.equal(show('D1'), '2');
  assert.equal(show('D2'), '40');
  assert.equal(show('D3'), '1');
  assert.equal(show('D4'), 'pear');
  assert.equal(show('D5'), 'n/a');
  assert.equal(show('D6'), 'none');
  assert.equal(show('E1'), 'big');
  assert.equal(show('E2'), 'oops');
  assert.equal(show('E3'), 'b');
  assert.equal(show('E4'), 'TRUE');
  assert.equal(show('E5'), 'PE4');
  assert.equal(show('E6'), '25.6%');
  assert.equal(show('E7'), '2.68');
  assert.equal(show('E8'), 'a+b+c');
  assert.equal(show('F2'), '2026-10');
  assert.equal(show('F3'), 'Oct 12, 2026');
  assert.equal(show('F4'), '20');
});

test('errors carry, a cycle says so, other sheets and quoted names resolve, a missing sheet is #REF!', () => {
  const { show, book } = bookOf([
    ['A1', '=1/0'], ['A2', '=A1+1'], ['A3', '=A4'], ['A4', '=A3'], ['A5', "='Other sheet'!B2*2"], ['A6', '=Nowhere!A1'], ['A7', '=NOPE(1)'],
    ['B2', '21', 1],
  ]);
  assert.equal(show('A1'), '#DIV/0!');
  assert.equal(show('A2'), '#DIV/0!');
  assert.equal(show('A3'), '#CYCLE!');
  assert.equal(show('A5'), '42');
  assert.equal(show('A6'), '#REF!');
  assert.equal(show('A7'), '#NAME?');
  assert.match(shown(book, book.sheets[0], key(6, 0)).error.why, /cannot work out NOPE/);
});

test('a function Integra lacks keeps the value the file was saved with, and says so', () => {
  const book = new Book({ sheets: [new Sheet('S')] });
  book.sheets[0].cells.set(key(0, 0), { f: 'FORECAST.LINEAR(4,B1:B3,C1:C3)', cached: 12.5 });
  book.sheets[0].cells.set(key(0, 1), { f: 'A1*2' });
  book.recalc();
  assert.equal(shown(book, book.sheets[0], key(0, 0)).text, '12.5');
  assert.match(shown(book, book.sheets[0], key(0, 0)).estimated, /FORECAST\.LINEAR/);
  assert.equal(shown(book, book.sheets[0], key(0, 1)).text, '25');
});

test('copying moves relative references only; inserting and deleting rows moves them, or makes #REF!', () => {
  assert.equal(shift('SUM($A1:B$2)+Other!C3', 1, 1), 'SUM($A2:C$2)+Other!D4');
  assert.equal(shift('A1', -1, 0), '#REF!');
  assert.equal(shift('sum( a1:a3 )', 1, 0), 'sum( A2:A4 )');
  const home = 'Sheet1';
  assert.equal(restructure('SUM(A1:A10)+B5', { sheet: home, home, axis: 'r', at: 2, count: -3 }), 'SUM(A1:A7)+#REF!');
  assert.equal(restructure('SUM(A1:A10)+B5', { sheet: home, home, axis: 'r', at: 2, count: 2 }), 'SUM(A1:A12)+B7');
  assert.equal(restructure('Other!A5+A5', { sheet: home, home, axis: 'r', at: 0, count: 1 }), 'Other!A5+A6');
  assert.equal(restructure('SUM(C:C)', { sheet: home, home, axis: 'c', at: 1, count: 1 }), 'SUM(D:D)');
  assert.equal(renameSheet("'Old one'!A1+A1", 'old one', 'New'), 'New!A1+A1');
  assert.equal(renameSheet('Gone!A1', 'Gone', null), '#REF!');
});

test('inserting rows moves cells, merges and formulas on every sheet', () => {
  const { book, show } = bookOf([['A1', '1'], ['A2', '2'], ['A3', '=SUM(A1:A2)'], ['A1', '=Sheet1!A3*10', 1]]);
  book.sheets[0].merges.push({ r1: 1, c1: 0, r2: 1, c2: 2 });
  restructureBook(book, 0, 'r', 1, 2);
  book.recalc();
  assert.equal(inputOf(book, book.sheets[0], key(4, 0)), '=SUM(A1:A4)');
  assert.equal(show('A5'), '3');
  assert.equal(inputOf(book, book.sheets[1], key(0, 0)), '=Sheet1!A5*10');
  assert.deepEqual(book.sheets[0].merges[0], { r1: 3, c1: 0, r2: 3, c2: 2 });
  assert.deepEqual(book.sheets[0].ops, [{ axis: 'r', at: 1, count: 2 }]);
});

test('typed entries: numbers in a format keep it, an apostrophe keeps text, a bad formula is refused', () => {
  assert.deepEqual(readInput('12%'), { v: 0.12, format: '0%' });
  assert.deepEqual(readInput('$1,234.50'), { v: 1234.5, format: '$#,##0.00' });
  assert.deepEqual(readInput('3/15/2026'), { v: serialOf(2026, 3, 15), format: 'm/d/yyyy' });
  assert.deepEqual(readInput("'007"), { v: '007' });
  assert.deepEqual(readInput('TRUE'), { v: true });
  assert.equal(readInput(''), null);
  assert.throws(() => readInput('=SUM(('));
  const book = new Book({ sheets: [new Sheet('S')] });
  book.sheets[0].cells.set(0, { v: '007' });
  assert.equal(inputOf(book, book.sheets[0], 0), "'007");
});

test('number formats: Excel codes, sections, dates and the 1900 leap-year serials', () => {
  assert.equal(formatNumber(1234.567, '#,##0.00'), '1,234.57');
  assert.equal(formatNumber(-1234.5, '$#,##0.00'), '-$1,234.50');
  assert.equal(formatNumber(-5, '#,##0 ;(#,##0)'), '(5)');
  assert.equal(formatNumber(0.2567, '0.00%'), '25.67%');
  assert.equal(formatNumber(3, '00'), '03');
  assert.equal(formatNumber(1500000, '#,##0,"K"'), '1,500K');
  assert.equal(formatNumber(45000, 'mmmm d, yyyy'), 'March 15, 2023');
  assert.equal(formatNumber(45000.75, 'h:mm AM/PM'), '6:00 PM');
  assert.equal(formatNumber(1 / 3, 'General'), '0.3333333333');
  assert.equal(formatNumber(123456789012, 'General'), '1.23457E+11');
  assert.equal(serialOf(1900, 3, 1), 61);
  assert.deepEqual(dateOf(60), { y: 1900, m: 2, d: 29 });
});

test('CSV: quoted fields, the file\'s own separator and line ending, formulas kept as typed', () => {
  assert.deepEqual(parseCsv('a,"b,c","d""e"\n"multi\nline",2\n'), [['a', 'b,c', 'd"e'], ['multi\nline', '2']]);
  assert.equal(sniff('a;b;c\n1;2;3'), ';');
  assert.equal(sniff('a\tb\n1\t2'), '\t');
  assert.equal(sniff('one column\nonly'), ',');
  const text = 'Name;Score\r\nAda;90\r\nBo;85\r\nTotal;=SUM(B2:B3)\r\n';
  const book = readCsv(text, 'scores');
  book.recalc();
  assert.equal(shown(book, book.sheets[0], key(3, 1)).text, '175');
  assert.equal(writeCsv(book), text);
  apply(book, [[0, key(1, 0), typed(book, null, '3/15/2026')]]);
  assert.equal(book.sheets[0].cells.get(key(1, 0)).v, '3/15/2026', 'a CSV has no formats to keep a date in, so it stays as written');
});

test('a note splits into slides on --- lines, outside code fences and after its properties', async () => {
  const { splitSlides, isPresentation } = await import('../src/renderer/js/slidesSplit.js');
  const text = '---\npresentation: true\n---\n\n# Title\n\nsub\n\n---\n\n## Two\n\n```\n---\n```\n\nNote:\nsay hello\n\n---\n\n## Three\n';
  const slides = splitSlides(text);
  assert.equal(slides.length, 3);
  assert.equal(slides[0].body, '# Title\n\nsub');
  assert.equal(slides[0].line, 4);
  assert.equal(slides[1].body, '## Two\n\n```\n---\n```');
  assert.equal(slides[1].notes, 'say hello');
  assert.equal(slides[2].body, '## Three');
  assert.ok(isPresentation(text));
  assert.ok(!isPresentation('# Just a note'));
});

test('an error or a missing range gives an error value, never a crash', async () => {
  const { FUNCTIONS, Grid, Err, isErr } = await import('../src/renderer/js/sheetFunctions.js');
  const range = new Grid([[1], [2]]);
  const div = new Err('#DIV/0!', 'Divided by zero');
  assert.equal(FUNCTIONS.SEARCH(div, 'text').code, '#DIV/0!', 'SEARCH passes the error on');
  assert.equal(FUNCTIONS.SEARCH('X', 'a x').valueOf(), 3, 'SEARCH still ignores case');
  for (const name of ['SUMIFS', 'AVERAGEIFS']) {
    const result = FUNCTIONS[name](5, range, '>0');
    assert.ok(isErr(result) && result.code === '#VALUE!', `${name} with a number where its range belongs`);
  }
  assert.equal(FUNCTIONS.SUMIFS(range, range, '>1'), 2);
});
