/*
 * A workbook as an OpenDocument spreadsheet (.ods), the format LibreOffice and Google Sheets also
 * write: every sheet, its values and formulas (in OpenFormula, worked-out values kept beside them),
 * number formats (decimals, grouping, currency, percentages, dates), bold, italic, underline, colours,
 * fills, alignment, wrapping, column widths and merged cells.
 *
 * A formula Integra cannot put into OpenFormula with certainty (a defined name, a whole column, an
 * array) is written as its value alone, so the file never holds a formula that means something else.
 */

import { zipSync, strToU8 } from 'fflate';
import { key } from './sheetBook.js';
import { valueOf } from './sheetCalc.js';
import { toPx } from './sheetGrid.js';
import { isDateCode } from './sheetFormat.js';
import { escXml as esc } from './officeXml.js';

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"';
const MIME = 'application/vnd.oasis.opendocument.spreadsheet';
const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n';

/** An Excel formula in OpenFormula (`of:=…`), or null if it cannot be said there for certain. */
export function openFormula(f) {
  const pieces = String(f).split(/("(?:[^"]|"")*")/);
  const out = [];
  for (let i = 0; i < pieces.length; i += 1) {
    let s = pieces[i];
    if (i % 2) { out.push(s); continue; } // a string literal, as it is
    if (/[{}#]|\b[A-Z]{1,3}:[A-Z]{1,3}\b|\b\d+:\d+\b/i.test(s)) return null;
    const ref = '(\\$?[A-Z]{1,3}\\$?\\d+)';
    s = s.replace(new RegExp(`(?:'((?:[^']|'')+)'|([A-Za-z_][\\w.]*))!${ref}(?::${ref})?`, 'g'), (_, quoted, bare, a, b) => {
      const sheet = `$'${(quoted ?? bare).replace(/''/g, "'").replace(/'/g, "''")}'`;
      return `[${sheet}.${a}${b ? `:${sheet}.${b}` : ''}]`;
    });
    s = s.replace(new RegExp(`(^|[^\\w.$'\\[])${ref}(?::${ref})?(?![\\w(])`, 'g'), (_, lead, a, b) => `${lead}[.${a}${b ? `:.${b}` : ''}]`);
    // Any other bare word that is not a function or TRUE/FALSE is a defined name: not certain.
    const rest = s.replace(/\[[^\]]*\]/g, '');
    if (/[A-Za-z_][\w.]*(?!\s*\()/.test(rest.replace(/\b(TRUE|FALSE)\b/gi, '').replace(/[A-Za-z_][\w.]*\s*\(/g, '('))) return null;
    out.push(s.replace(/,/g, ';'));
  }
  return `of:=${out.join('')}`;
}

/** A number format as an ODF data style's body, and the cell's value type; null for General. */
function dataStyle(code) {
  if (!code || /^general$/i.test(code)) return null;
  const first = code.split(';')[0];
  if (isDateCode(first)) {
    const parts = first.replace(/"[^"]*"|\\./g, '').match(/y+|m+|d+|h+|s+|AM\/PM|[^ymdhs]+/gi) || [];
    const time = /h|s/i.test(first);
    const body = parts.map((p, i) => {
      const l = p.toLowerCase();
      if (l[0] === 'y') return `<number:year${l.length > 2 ? ' number:style="long"' : ''}/>`;
      if (l[0] === 'd') return l.length > 2 ? `<number:day-of-week${l.length > 3 ? ' number:style="long"' : ''}/>` : `<number:day${l.length > 1 ? ' number:style="long"' : ''}/>`;
      if (l[0] === 'h') return `<number:hours${l.length > 1 ? ' number:style="long"' : ''}/>`;
      if (l[0] === 's') return `<number:seconds${l.length > 1 ? ' number:style="long"' : ''}/>`;
      if (l === 'am/pm') return '<number:am-pm/>';
      if (l[0] === 'm') {
        const minute = time && (/h\W*$/i.test(parts.slice(0, i).join('')) || /^\W*s/i.test(parts.slice(i + 1).join('')));
        if (minute) return `<number:minutes${l.length > 1 ? ' number:style="long"' : ''}/>`;
        return `<number:month${l.length > 3 ? ' number:style="long" number:textual="true"' : l.length === 3 ? ' number:textual="true"' : l.length === 2 ? ' number:style="long"' : ''}/>`;
      }
      return `<number:text>${esc(p)}</number:text>`;
    }).join('');
    return { type: 'date', tag: 'date-style', body };
  }
  const decimals = (/\.(0+)/.exec(first)?.[1] || '').length;
  const grouping = /#,##|0,0/.test(first) ? ' number:grouping="true"' : '';
  const number = `<number:number number:decimal-places="${decimals}" number:min-decimal-places="${decimals}" number:min-integer-digits="1"${grouping}/>`;
  const prefix = (/^(?:"([^"]*)"|\[\$([^\]-]*)[^\]]*\]|([$€£¥]))/.exec(first.replace(/\\(.)/g, '$1')) || []).slice(1).find((x) => x != null) || '';
  if (first.includes('%')) return { type: 'percentage', tag: 'percentage-style', body: `${number}<number:text>%</number:text>` };
  return { type: 'float', tag: 'number-style', body: `${prefix ? `<number:text>${esc(prefix)}</number:text>` : ''}${number}` };
}

const isoOf = (serial) => new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86400000)).toISOString().slice(0, 19);

/** The workbook's bytes as .ods. */
export function odsWorkbook(book) {
  const styles = [], cellStyles = new Map(), dataStyles = new Map(), columnStyles = new Map();
  function columnStyle(px) {
    const width = `${(px / 96).toFixed(3)}in`;
    if (!columnStyles.has(width)) {
      const name = `co${columnStyles.size + 1}`;
      columnStyles.set(width, name);
      styles.push(`<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${width}"/></style:style>`);
    }
    return columnStyles.get(width);
  }
  /** The cell style for a cell's look (and its number format's data style), or null for the default. */
  function cellStyle(xf) {
    const data = dataStyle(xf.numFmt);
    const id = JSON.stringify([xf.bold, xf.italic, xf.underline, xf.color, xf.fill, xf.align, xf.wrap, xf.numFmt]);
    if (cellStyles.has(id)) return { name: cellStyles.get(id), data };
    let dataName = '';
    if (data) {
      if (!dataStyles.has(xf.numFmt)) { dataStyles.set(xf.numFmt, `N${dataStyles.size + 1}`); styles.push(`<number:${data.tag} style:name="N${dataStyles.size}">${data.body}</number:${data.tag}>`); }
      dataName = ` style:data-style-name="${dataStyles.get(xf.numFmt)}"`;
    }
    const cell = [xf.fill && `fo:background-color="${xf.fill}"`, xf.wrap && 'fo:wrap-option="wrap"'].filter(Boolean).join(' ');
    const text = [xf.bold && 'fo:font-weight="bold"', xf.italic && 'fo:font-style="italic"', xf.underline && 'style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"', xf.color && `fo:color="${xf.color}"`].filter(Boolean).join(' ');
    if (!dataName && !cell && !text && !xf.align) { cellStyles.set(id, null); return { name: null, data }; }
    const name = `ce${cellStyles.size + 1}`;
    cellStyles.set(id, name);
    styles.push(`<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${dataName}>${cell ? `<style:table-cell-properties ${cell}/>` : ''}${xf.align ? `<style:paragraph-properties fo:text-align="${{ left: 'start', center: 'center', right: 'end' }[xf.align] || 'start'}"/>` : ''}${text ? `<style:text-properties ${text}/>` : ''}</style:style>`);
    return { name, data };
  }

  const tables = book.sheets.map((sheet) => {
    const rows = sheet.cells.size ? sheet.maxRow() + 1 : 1, cols = sheet.cells.size ? sheet.maxCol() + 1 : 1;
    const span = new Map(), covered = new Set();
    for (const m of sheet.merges) {
      span.set(key(m.r1, m.c1), m);
      for (let r = m.r1; r <= m.r2; r += 1) for (let c = m.c1; c <= m.c2; c += 1) if (r !== m.r1 || c !== m.c1) covered.add(key(r, c));
    }
    const columns = [];
    for (let c = 0; c < cols; c += 1) columns.push(`<table:table-column table:style-name="${columnStyle(toPx(sheet.widths.get(c) ?? sheet.defaultWidth ?? 8.43))}"/>`);
    const out = [];
    for (let r = 0; r < rows; r += 1) {
      let row = '';
      for (let c = 0; c < cols; c += 1) {
        const k = key(r, c);
        if (covered.has(k)) { row += '<table:covered-table-cell/>'; continue; }
        const cell = sheet.cells.get(k);
        const m = span.get(k);
        const spans = m ? ` table:number-columns-spanned="${m.c2 - m.c1 + 1}" table:number-rows-spanned="${m.r2 - m.r1 + 1}"` : '';
        if (!cell && !m) { row += '<table:table-cell/>'; continue; }
        const xf = book.styles?.xf(cell?.s || 0) || {};
        const { name, data } = cellStyle(xf);
        const styleAttr = name ? ` table:style-name="${name}"` : '';
        const v = cell ? valueOf(sheet, k) : null;
        const formula = cell?.f != null ? openFormula(cell.f) : null;
        const f = formula ? ` table:formula="${esc(formula)}"` : '';
        let value = '', textOut = '';
        if (typeof v === 'number') {
          const type = data?.type || 'float';
          value = type === 'date' ? ` office:value-type="date" office:date-value="${isoOf(v)}"` : ` office:value-type="${type}" office:value="${v}"`;
          textOut = String(v);
        } else if (typeof v === 'boolean') { value = ` office:value-type="boolean" office:boolean-value="${v}"`; textOut = v ? 'TRUE' : 'FALSE'; }
        else if (v && typeof v === 'object') { textOut = v.code || ''; value = ' office:value-type="string"'; }
        else if (v != null && v !== '') { textOut = String(v); value = ' office:value-type="string"'; }
        row += `<table:table-cell${styleAttr}${f}${value}${spans}>${textOut ? `<text:p>${esc(textOut)}</text:p>` : ''}</table:table-cell>`;
      }
      out.push(`<table:table-row>${row}</table:table-row>`);
    }
    return `<table:table table:name="${esc(sheet.name)}">${columns.join('')}${out.join('')}</table:table>`;
  }).join('');

  const content = `${DECL}<office:document-content ${NS} office:version="1.2"><office:automatic-styles>${styles.join('')}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
  const manifest = `${DECL}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
  const stylesXml = `${DECL}<office:document-styles ${NS} office:version="1.2"><office:styles><style:style style:name="Default" style:family="table-cell"/></office:styles></office:document-styles>`;
  // The mimetype first and stored, as the format requires.
  return zipSync({ mimetype: [strToU8(MIME), { level: 0 }], 'META-INF/manifest.xml': strToU8(manifest), 'content.xml': strToU8(content), 'styles.xml': strToU8(stylesXml) });
}
