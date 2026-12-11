/*
 * CSV and TSV files in the spreadsheet: one sheet, no styles, written back as plain text.
 *
 * What was typed is what is kept, formulas included (`=SUM(B2:B9)`), as Excel and Numbers both
 * read a leading `=` in a CSV as a formula. The separator is the file's own — comma, semicolon or
 * tab, whichever its first lines use consistently — and so is its line ending.
 */

import { Book, Sheet, key, inputOf } from './sheetBook.js';

/** The separator a text uses: the candidate that splits its first lines into the same number of fields, most fields first. */
export function sniff(text, fallback = ',') {
  const sample = text.slice(0, 64 * 1024);
  let best = fallback, bestCount = 1;
  for (const sep of [',', ';', '\t']) {
    const counts = parseCsv(sample, sep).slice(0, 10).filter((row) => row.some((f) => f !== '')).map((row) => row.length);
    if (counts.length && counts.every((n) => n === counts[0]) && counts[0] > bestCount) { best = sep; bestCount = counts[0]; }
  }
  return best;
}

/** Rows of fields, RFC 4180: quoted fields may hold separators, quotes ("") and line breaks. */
export function parseCsv(text, sep = ',') {
  const rows = [];
  let row = [], field = '', quoted = false, i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; }
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** A CSV text as a one-sheet Book. */
export function readCsv(text, name, ext = 'csv') {
  const sep = sniff(text, ext === 'tsv' ? '\t' : ',');
  const sheet = new Sheet(name);
  parseCsv(text, sep).forEach((fields, r) => fields.forEach((field, c) => {
    if (field === '') return;
    let cell;
    if (/^=./.test(field)) cell = { f: field.slice(1) };
    else if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(field.trim())) cell = { v: Number(field) };
    else if (/^(true|false)$/i.test(field.trim())) cell = { v: /^true$/i.test(field.trim()) };
    else cell = { v: field };
    sheet.cells.set(key(r, c), cell);
  }));
  const book = new Book({ sheets: [sheet], kind: 'csv' });
  book.sep = sep;
  book.eol = /\r\n/.test(text) ? '\r\n' : '\n';
  return book;
}

/** The Book's one sheet as CSV text again. */
export function writeCsv(book) {
  const sheet = book.sheets[0];
  const sep = book.sep || ',';
  const quote = (s) => (s.includes(sep) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lastRow = sheet.cells.size ? sheet.maxRow() : -1;
  // Every record as wide as the widest, as RFC 4180 has it.
  const width = sheet.cells.size ? sheet.maxCol() + 1 : 0;
  const lines = [];
  for (let r = 0; r <= lastRow; r += 1) {
    const fields = [];
    for (let c = 0; c < width; c += 1) {
      const k = key(r, c);
      const cell = sheet.cells.get(k);
      // Text that would read back as a number or a formula keeps the apostrophe that says it is text.
      fields.push(quote(cell ? (cell.f != null ? `=${cell.f}` : typeof cell.v === 'string' ? cell.v : inputOf(book, sheet, k)) : ''));
    }
    lines.push(fields.join(sep));
  }
  return lines.join(book.eol || '\n') + (lines.length ? book.eol || '\n' : '');
}
