'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaults, clean, printOptions, MARGINS, BAND } = require('../src/main/pdfExport');

test('the paper size follows the country: Letter in North America, A4 elsewhere', () => {
  assert.equal(defaults('US').pageSize, 'Letter');
  assert.equal(defaults('ca').pageSize, 'Letter');
  assert.equal(defaults('GB').pageSize, 'A4');
  assert.equal(defaults('').pageSize, 'A4');
});

test('settings from the renderer are reduced to known values', () => {
  const o = clean({ pageSize: 'A5', margins: 'wide', scale: '120', landscape: true, header: true, breakH1: 'yes', title: false }, 'GB');
  assert.equal(o.pageSize, 'A5');
  assert.equal(o.margins, 'wide');
  assert.equal(o.scale, 120);
  assert.equal(o.landscape, true);
  assert.equal(o.header, true);
  assert.equal(o.title, false);
  assert.equal(o.breakH1, false, 'a non-boolean flag keeps its default');
  const bad = clean({ pageSize: '../../etc', margins: 'constructor', scale: 5000 }, 'GB');
  assert.equal(bad.pageSize, 'A4');
  assert.equal(bad.margins, 'normal');
  assert.equal(bad.scale, 100);
});

test('the margin keeps room for a header or page numbers, even at None', () => {
  const none = printOptions(clean({ margins: 'none', pageNumbers: true, header: false }), 'Note');
  assert.equal(none.margins.left, 0);
  assert.equal(none.margins.top, 0);
  assert.equal(none.margins.bottom, BAND);
  assert.equal(none.displayHeaderFooter, true);
  const bare = printOptions(clean({ margins: 'normal', pageNumbers: false, header: false }), 'Note');
  assert.equal(bare.displayHeaderFooter, false);
  assert.equal(bare.margins.top, MARGINS.normal);
  assert.equal(bare.generateDocumentOutline, true);
});

test('the note name in the header is escaped, and page numbers use Chromium\'s fields', () => {
  const o = printOptions(clean({ header: true, pageNumbers: true }), '<img src=x onerror=alert(1)> & co');
  assert.ok(!o.headerTemplate.includes('<img'));
  assert.ok(o.headerTemplate.includes('&#60;img'));
  assert.ok(o.footerTemplate.includes('class="pageNumber"') && o.footerTemplate.includes('class="totalPages"'));
  const plain = printOptions(clean({ header: false, pageNumbers: true }), 'Note');
  assert.equal(plain.headerTemplate, '<span></span>', 'no header means an empty one, not Chromium\'s date and URL');
});

test('custom margins convert millimetres independently and reserve header/footer bands', () => {
  const o = clean({ margins: 'custom', customMargins: { top: 0, right: 25.4, bottom: 5, left: 12.7 }, header: true });
  const printed = printOptions(o, 'Report');
  assert.deepEqual(printed.margins, { top: BAND, right: 1, bottom: BAND, left: 0.5 });
  assert.ok(printed.headerTemplate.includes('padding:0 1in 0 0.5in'));
  assert.equal(printed.generateTaggedPDF, true);
});

test('malformed and old settings inherit safe typography and margins', () => {
  assert.deepEqual(clean(null), defaults());
  assert.deepEqual(clean([]), defaults());
  const o = clean({ font: 'url(evil)', fontSize: Infinity, lineHeight: -1,
    margins: 'custom', customMargins: { top: -1, left: 999, right: null, bottom: '25.4' } });
  assert.equal(o.font, 'note');
  assert.equal(o.fontSize, 0);
  assert.equal(o.lineHeight, 0);
  assert.deepEqual(o.customMargins, { top: 19.05, left: 19.05, right: 19.05, bottom: 25.4 });
  const typography = clean({ font: 'serif', fontSize: '12.5', lineHeight: '1.5', scale: 137 });
  assert.equal(typography.font, 'serif');
  assert.equal(typography.fontSize, 12.5);
  assert.equal(typography.lineHeight, 1.5);
  assert.equal(printOptions(typography, 'Note').scale, 1.37);
});
