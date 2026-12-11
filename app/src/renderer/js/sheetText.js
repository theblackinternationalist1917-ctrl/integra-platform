/*
 * A spreadsheet as the assistant and the vault search read it: each sheet one page, headed by its
 * name, its rows as tab-separated values as the grid shows them (formulas worked out, formats
 * applied). Read through the same file channels and the same reader as the grid, so main never
 * parses a workbook itself.
 */

import { Parts } from './docxZip.js';
import { readWorkbook } from './sheetXlsx.js';
import { readCsv } from './sheetCsv.js';
import { shown, rowOf, colOf } from './sheetBook.js';

const CELLS = 200000;

export async function sheetPages(api, path) {
  const csv = /\.csv$/i.test(path);
  const file = await (csv ? api.csvFile : api.xlsxFile).read(path);
  const book = csv
    ? readCsv(new TextDecoder().decode(file.bytes), path.split('/').pop().replace(/\.csv$/i, ''))
    : readWorkbook(new Parts(file.bytes, { required: '[Content_Types].xml', kind: 'a spreadsheet' }), (t) => new DOMParser().parseFromString(t, 'application/xml'));
  book.recalc();
  let budget = CELLS;
  const pages = book.sheets.map((sheet) => {
    const rows = new Map();
    for (const k of [...sheet.cells.keys()].sort((a, b) => a - b)) {
      if (budget-- <= 0) break;
      const text = shown(book, sheet, k)?.text;
      if (!text) continue;
      if (!rows.has(rowOf(k))) rows.set(rowOf(k), []);
      rows.get(rowOf(k))[colOf(k)] = text.replace(/[\t\n]/g, ' ');
    }
    const lines = [...rows.values()].map((cells) => Array.from(cells, (v) => v ?? '').join('\t'));
    return [csv ? '' : `Sheet: ${sheet.name}`, ...lines].filter((l, i) => i || l).join('\n');
  });
  return { pages, mtimeMs: file.mtimeMs, size: file.size };
}

