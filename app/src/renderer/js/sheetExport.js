/*
 * The spreadsheet's exports (officeExport.js), as Excel and Google Sheets offer them: the sheet as a
 * printed table (PDF, printing, a web page), the workbook as Excel (the file itself, or a CSV made
 * into a workbook) and as OpenDocument (sheetOds.js), and the sheet's shown values as CSV or TSV.
 * A PDF, a CSV and a TSV are of the sheet on screen, as both apps do it.
 */

import { key } from './sheetBook.js';
import { shown } from './sheetBook.js';
import { toPx } from './sheetGrid.js';
import { Parts } from './docxZip.js';
import { readWorkbook } from './sheetXlsx.js';
import { writeWorkbook } from './sheetXlsxWrite.js';
import { blankXlsx } from './officeBlank.js';
import { odsWorkbook } from './sheetOds.js';
import { printHtml } from './officeExport.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const bytes = (text) => new TextEncoder().encode(text);
const xmlIo = { parseXml: (text) => new DOMParser().parseFromString(text, 'application/xml'), serializeXml: (doc) => new XMLSerializer().serializeToString(doc) };

/** The sheet on screen as an HTML table: shown values, column widths, merges, and each cell's look. */
export function sheetPage(ctx) {
  const book = ctx.book, sheet = ctx.sheet();
  const rows = sheet.cells.size ? sheet.maxRow() + 1 : 1, cols = sheet.cells.size ? sheet.maxCol() + 1 : 1;
  const covered = new Set(), spans = new Map();
  for (const m of sheet.merges) {
    spans.set(key(m.r1, m.c1), m);
    for (let r = m.r1; r <= m.r2; r += 1) for (let c = m.c1; c <= m.c2; c += 1) if (r !== m.r1 || c !== m.c1) covered.add(key(r, c));
  }
  let width = 0;
  const colgroup = [];
  // Each column at least as wide as in the sheet, wider where its values need it (never cut off on paper).
  for (let c = 0; c < cols; c += 1) { const px = toPx(sheet.widths.get(c) ?? sheet.defaultWidth ?? 8.43); width += px; colgroup.push(`<col style="width:${px}px">`); }
  const body = [];
  for (let r = 0; r < rows; r += 1) {
    const cells = [];
    for (let c = 0; c < cols; c += 1) {
      const k = key(r, c);
      if (covered.has(k)) continue;
      const look = shown(book, sheet, k);
      const m = spans.get(k);
      const span = m ? ` colspan="${m.c2 - m.c1 + 1}" rowspan="${m.r2 - m.r1 + 1}"` : '';
      const xf = look?.xf || {};
      const style = [
        look?.align && look.align !== 'left' && `text-align:${look.align}`,
        xf.bold && 'font-weight:700', xf.italic && 'font-style:italic', xf.underline && 'text-decoration:underline',
        xf.color && `color:${xf.color}`, xf.fill && `background:${xf.fill}`, xf.wrap && 'white-space:pre-wrap',
      ].filter(Boolean).join(';');
      cells.push(`<td${span}${style ? ` style="${style}"` : ''}>${esc(look?.text ?? '')}</td>`);
    }
    body.push(`<tr>${cells.join('')}</tr>`);
  }
  const landscape = width > 720;
  return {
    css: `@page { size: ${landscape ? 'letter landscape' : 'letter'}; margin: 0.5in; }
      body { font-family: var(--font-ui); font-size: 10pt; color: #111; }
      h1 { margin: 0 0 8px; font-size: 11pt; font-weight: 600; color: #555; }
      table { border-collapse: collapse; }
      td { border: 1px solid #d4d4d4; padding: 2px 5px; vertical-align: bottom; white-space: pre; font-variant-numeric: tabular-nums; }
      tr { break-inside: avoid; }`,
    body: `${book.sheets.length > 1 ? `<h1>${esc(sheet.name)}</h1>` : ''}<table><colgroup>${colgroup.join('')}</colgroup><tbody>${body.join('')}</tbody></table>`,
  };
}

/** The sheet on screen as delimited text, each cell as it is shown (Excel's and Google's CSV). */
export function sheetDelimited(ctx, sep) {
  const book = ctx.book, sheet = ctx.sheet();
  if (!sheet.cells.size) return '\n';
  const quote = (s) => (s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [];
  for (let r = 0; r <= sheet.maxRow(); r += 1) {
    const fields = [];
    for (let c = 0; c <= sheet.maxCol(); c += 1) fields.push(quote(shown(book, sheet, key(r, c))?.text ?? ''));
    lines.push(fields.join(sep));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** The workbook as an Excel file: the file itself, or a CSV's one sheet written into a new workbook. */
function excel(ctx) {
  if (ctx.book.kind !== 'csv') return null;
  const book = readWorkbook(new Parts(blankXlsx(), { required: '[Content_Types].xml', kind: 'a spreadsheet' }), xmlIo.parseXml);
  const [into] = book.sheets, from = ctx.book.sheets[0];
  for (const [k, cell] of from.cells) into.cells.set(k, { ...cell, s: 0, raw: null });
  into.name = from.name.slice(0, 31) || 'Sheet1';
  into.changed = true;
  book.recalc();
  return writeWorkbook(book, xmlIo);
}

/** The Export menu's copies, in Excel's and Google Sheets' order. */
export function sheetCopies(ctx) {
  return [
    { label: 'Excel workbook', ext: 'xlsx', make: async () => excel(ctx) },
    { label: 'OpenDocument spreadsheet', ext: 'ods', make: async () => odsWorkbook(ctx.book) },
    '-',
    { label: 'CSV, this sheet', ext: 'csv', make: async () => bytes(sheetDelimited(ctx, ',')) },
    { label: 'Tab-separated values, this sheet', ext: 'tsv', make: async () => bytes(sheetDelimited(ctx, '\t')) },
    { label: 'Web page, this sheet', ext: 'html', make: async () => bytes(printHtml({ title: ctx.sheet().name, ...sheetPage(ctx) })) },
  ];
}
