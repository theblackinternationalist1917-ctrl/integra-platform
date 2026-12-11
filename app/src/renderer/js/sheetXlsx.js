/*
 * An .xlsx file read into a Book (sheetBook.js), keeping what the writer needs to put it back.
 *
 * The file is the model, as with Word documents (docxReader.js): every part Integra does not
 * change is written back byte for byte, and inside a sheet each untouched cell keeps its own XML.
 * Small parts (the workbook, relationships, styles) are read as a DOM. Sheet data is streamed
 * through xmlScan.js instead: a sheet can hold a hundred thousand cells, and the writer needs
 * each cell's exact text, which a DOM does not keep.
 */

import { Book, Sheet, key } from './sheetBook.js';
import { XlsxStyles } from './sheetStyles.js';
import { shift, parseAddress, address } from './sheetFormula.js';
import { Err } from './sheetFunctions.js';
import { serialOf } from './sheetFormat.js';
import { scanXml, unescapeOoxml, attributeText, escapeXml } from './xmlScan.js';

export { escapeXml };

const REL = /officeDocument\/2006\/relationships|ooxml\/officeDocument\/relationships/;

/** `target` resolved against the folder `dir`, with "." and ".." segments worked out. */
function resolvePath(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const segments = [];
  for (const segment of (dir + target).split('/')) {
    if (segment === '..') segments.pop();
    else if (segment !== '.') segments.push(segment);
  }
  return segments.join('/');
}

/** A part's relationships: id → { type, target (a part name) }. */
function relsOf(parts, partName, parseXml) {
  const dir = partName.includes('/') ? partName.slice(0, partName.lastIndexOf('/') + 1) : '';
  const relsName = `${dir}_rels/${partName.slice(dir.length)}.rels`;
  const out = new Map();
  if (!parts.has(relsName)) return out;
  for (const rel of [...parseXml(parts.text(relsName)).getElementsByTagName('Relationship')]) {
    if (rel.getAttribute('TargetMode') === 'External') continue;
    out.set(rel.getAttribute('Id'), {
      type: rel.getAttribute('Type').split('/').pop(),
      target: resolvePath(dir, rel.getAttribute('Target')),
    });
  }
  return out;
}

/** An Excel date-time ("2024-10-10T12:00:00") as a serial number, or the text if it is not one. */
function dateSerial(text) {
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) return text;
  const day = serialOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  const seconds = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  return day + seconds / 86400;
}

/** One cell's value from its type attribute `t`, its <v> text and its inline string. */
function valueOf(t, v, inline, strings) {
  if (t === 'inlineStr') return inline ?? '';
  if (v == null) return null;
  if (t === 's') return strings[Number(v)] ?? '';
  if (t === 'str') return v;
  if (t === 'b') return v === '1' || v === 'true';
  if (t === 'e') return new Err(v.trim());
  if (t === 'd') return dateSerial(v);
  const n = Number(v);
  return Number.isNaN(n) ? v : n;
}

/*
 * Rich text — a shared string (<si>) or an inline one (<is>) — is runs of <t> elements whose
 * text is joined. East Asian files may add a phonetic guide (<rPh>) with <t>s of its own,
 * which Excel does not show and which are left out here too.
 */
class RichText {
  constructor() { this.text = ''; this.phonetic = 0; this.inRun = false; }
  open(element) {
    if (element.name === 'rPh') this.phonetic++;
    else if (element.name === 't' && !this.phonetic) this.inRun = true;
  }
  close(element) {
    if (element.name === 'rPh') this.phonetic--;
    else if (element.name === 't') this.inRun = false;
  }
  add(text) { if (this.inRun) this.text += text; }
  value() { return unescapeOoxml(this.text); }
}

/** The shared string table (sharedStrings.xml): index → text. */
function sharedStrings(xml) {
  const strings = [];
  let item = null;
  scanXml(xml, {
    open(element) {
      if (element.name === 'si' && element.depth === 1) item = new RichText();
      else item?.open(element);
    },
    close(element) {
      if (element.name === 'si' && element.depth === 1) { strings.push(item.value()); item = null; } else item?.close(element);
    },
    text(text) { item?.add(text); },
  });
  return strings;
}

/** What is known about one <c> element while it is being read. */
class CellReader {
  constructor(element) {
    this.element = element;
    this.formula = null;        // { attrs, text } of its <f>, if any
    this.value = null;          // the text of its <v>, if any
    this.inline = null;         // a RichText for its <is>, if any
    this.into = null;           // 'formula' or 'value' while inside that child
  }
  open(element) {
    if (element.parent === this.element) {
      if (element.name === 'f') { this.formula = { attrs: element.attrs, text: '' }; this.into = 'formula'; }
      if (element.name === 'v') { this.value = ''; this.into = 'value'; }
      if (element.name === 'is') this.inline = new RichText();
    } else this.inline?.open(element);
  }
  close(element) {
    if (element.parent === this.element) {
      // An empty <v/> means no value, as if it were absent, not the number 0.
      if (element.name === 'v' && element.end === element.openEnd) this.value = null;
      this.into = null;
    } else this.inline?.close(element);
  }
  add(text) {
    if (this.into === 'formula') this.formula.text += text;
    else if (this.into === 'value') this.value += text;
    else this.inline?.add(text);
  }
}

/** A worksheet part's text into `sheet`. */
export function readSheet(sheet, xml, strings) {
  const masters = new Map(); // shared formula index → { f, r, c }
  let row = -1;
  let nextRow = 0;
  let nextCol = 0;
  let cell = null;

  /** The cell `reader` has finished reading, added to the sheet. */
  function addCell(reader) {
    const { element } = reader;
    const at = element.attrs.r ? parseAddress(element.attrs.r) : { r: row, c: nextCol };
    if (!at) return;
    nextCol = at.c + 1;
    const value = valueOf(element.attrs.t, reader.value == null ? null : unescapeOoxml(reader.value),
      reader.inline?.value(), strings);
    const result = { s: Number(element.attrs.s || 0), raw: xml.slice(element.start, element.end), at: address(at.r, at.c) };

    if (reader.formula) {
      const { attrs } = reader.formula;
      let f = reader.formula.text ? unescapeOoxml(reader.formula.text) : null;
      // A shared formula is written once, on its first cell; the others say only which group they are in.
      if (attrs.t === 'shared') {
        if (f) masters.set(attrs.si, { f, r: at.r, c: at.c });
        else if (masters.has(attrs.si)) {
          const master = masters.get(attrs.si);
          f = shift(master.f, at.r - master.r, at.c - master.c);
        }
        result.shared = attrs.si;
      }
      // An array formula or a data table is shown as its saved value: Integra does not work those out.
      if (f && attrs.t !== 'array' && attrs.t !== 'dataTable') {
        result.f = f;
        result.cached = value;
      } else {
        result.v = value;
        if (f) result.held = f;
      }
    } else result.v = value;

    if (result.f == null && result.v == null && !result.s) return;
    sheet.cells.set(key(at.r, at.c), result);
  }

  function addColumns(element) {
    const { attrs } = element;
    const min = Number(attrs.min) - 1;
    const max = Number(attrs.max) - 1;
    // A span over most of the sheet (often min=1 max=16384) is kept whole, not one entry per column.
    if (max - min > 256) { sheet.wideCols.push(xml.slice(element.start, element.end)); return; }
    const rest = attributeText(attrs, ['min', 'max', 'width', 'customWidth']);
    for (let c = min; c <= max; c += 1) {
      if (attrs.width) sheet.widths.set(c, Number(attrs.width));
      if (rest) sheet.colAttrs.set(c, rest);
    }
  }

  scanXml(xml, {
    open(element) {
      if (cell) { cell.open(element); return; }
      const parent = element.parent?.name;
      if (element.name === 'row' && parent === 'sheetData') {
        row = element.attrs.r ? Number(element.attrs.r) - 1 : nextRow;
        nextRow = row + 1;
        nextCol = 0;
        // The row's own attributes (height, hidden, style), kept to write back; its number and spans are the writer's.
        const kept = attributeText(element.attrs, ['r', 'spans']);
        if (kept) sheet.rows.set(row, kept);
      } else if (element.name === 'c' && parent === 'row') {
        cell = new CellReader(element);
      } else if (element.name === 'mergeCell' && element.attrs.ref) {
        const [a, b = a] = element.attrs.ref.split(':').map(parseAddress);
        if (a && b) sheet.merges.push({ r1: a.r, c1: a.c, r2: b.r, c2: b.c });
      } else if (element.name === 'sheetFormatPr' && element.attrs.defaultColWidth) {
        sheet.defaultWidth = Number(element.attrs.defaultColWidth);
      }
    },
    close(element) {
      if (cell && element === cell.element) { addCell(cell); cell = null; } else if (cell) cell.close(element);
      else if (element.name === 'col' && element.parent?.name === 'cols') addColumns(element);
    },
    text(text) { cell?.add(text); },
  });
  sheet.xml = xml;
}

/** The workbook in `parts` (docxZip.js Parts), as a Book. */
export function readWorkbook(parts, parseXml) {
  const root = relsOf(parts, '', parseXml);
  const office = [...root.values()].find((r) => r.type === 'officeDocument');
  if (!office || !parts.has(office.target)) throw new Error('This is not a spreadsheet');
  const wbName = office.target;
  const wb = parseXml(parts.text(wbName));
  const rels = relsOf(parts, wbName, parseXml);
  const byType = (type) => [...rels.values()].find((r) => r.type === type)?.target;

  const sst = byType('sharedStrings');
  const strings = sst && parts.has(sst) ? sharedStrings(parts.text(sst)) : [];
  const stylesName = byType('styles');
  const styles = new XlsxStyles(stylesName && parts.has(stylesName) ? parseXml(parts.text(stylesName)) : null, parseXml);

  const sheets = [];
  for (const node of [...wb.getElementsByTagNameNS(wb.documentElement.namespaceURI, 'sheet')]) {
    const idAttr = [...node.attributes].find((x) => REL.test(x.namespaceURI || '') && x.localName === 'id');
    const rel = rels.get(idAttr?.value);
    if (!rel || rel.type !== 'worksheet' || !parts.has(rel.target)) continue;
    const sheet = new Sheet(node.getAttribute('name'));
    Object.assign(sheet, { part: rel.target, relId: idAttr.value, hidden: Boolean(node.getAttribute('state') && node.getAttribute('state') !== 'visible') });
    readSheet(sheet, parts.text(rel.target), strings);
    // Inserting rows would leave tables, charts, comments and pivots pointing at the wrong cells.
    const own = relsOf(parts, rel.target, parseXml);
    sheet.anchored = [...own.values()].some((r) => ['table', 'drawing', 'comments', 'pivotTable', 'vmlDrawing'].includes(r.type));
    sheets.push(sheet);
  }
  if (!sheets.length) throw new Error('This spreadsheet has no worksheets Integra can show');

  const names = new Map();
  for (const def of [...wb.getElementsByTagNameNS(wb.documentElement.namespaceURI, 'definedName')]) {
    const name = def.getAttribute('name');
    if (!name || name.startsWith('_xlnm.') || def.getAttribute('localSheetId') != null) continue;
    names.set(name.toLowerCase(), { name, text: def.textContent, ast: null });
  }
  const book = new Book({ sheets, styles, names, kind: 'xlsx' });
  Object.assign(book, { parts, workbookPart: wbName, workbookXml: parts.text(wbName), stylesPart: stylesName || 'xl/styles.xml', rels });
  return book;
}
