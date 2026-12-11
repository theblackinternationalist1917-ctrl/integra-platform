/*
 * A Book written back into its .xlsx.
 *
 * Only what changed is rewritten. A sheet nobody edited keeps its part byte for byte; in an edited
 * sheet the cell data is written out again, but each cell nobody touched keeps its own XML (with
 * its new address, if rows or columns moved), and everything around the data — views, conditional
 * formats, validations, links, print settings — is kept, its cell ranges moved with the rows.
 * Excel is asked to work the formulas out again on opening (`fullCalcOnLoad`), so even a function
 * Integra cannot calculate comes out right there.
 */

import { rowOf, colOf } from './sheetBook.js';
import { address, restructure, ERRORS } from './sheetFormula.js';
import { isErr } from './sheetFunctions.js';
import { escapeXml, scanXml, sections, startTag, applyEdits } from './xmlScan.js';
import { S } from './sheetStyles.js';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WS = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const TAIL = ['phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

export const blankSheetXml = () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${S}" xmlns:r="${R}"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;

const same = (a, b) => (isErr(a) || isErr(b) ? isErr(a) && isErr(b) && a.code === b.code : a === b);

/** One cell written fresh: its formula and the value it works out to, or its constant. */
function cellXml(p, at, cell, value) {
  const s = cell.s ? ` s="${cell.s}"` : '';
  const f = cell.f != null ? `<${p}f>${escapeXml(cell.f)}</${p}f>` : '';
  const v = cell.f != null ? value : cell.v;
  if (v == null || v === '') return f ? `<${p}c r="${at}"${s}>${f}</${p}c>` : `<${p}c r="${at}"${s}/>`;
  if (typeof v === 'number') return `<${p}c r="${at}"${s}>${f}<${p}v>${String(v)}</${p}v></${p}c>`;
  if (typeof v === 'boolean') return `<${p}c r="${at}"${s} t="b">${f}<${p}v>${v ? 1 : 0}</${p}v></${p}c>`;
  if (isErr(v)) return ERRORS.includes(v.code) ? `<${p}c r="${at}"${s} t="e">${f}<${p}v>${v.code}</${p}v></${p}c>` : `<${p}c r="${at}"${s}>${f}<${p}v>0</${p}v></${p}c>`;
  if (f) return `<${p}c r="${at}"${s} t="str">${f}<${p}v>${escapeXml(v)}</${p}v></${p}c>`;
  return `<${p}c r="${at}"${s} t="inlineStr"><${p}is><${p}t xml:space="preserve">${escapeXml(v)}</${p}t></${p}is></${p}c>`;
}

/** A kept cell's own XML with its address (`r`) changed to `at`; the rest is untouched. */
function readdressed(raw, at) {
  let edit = null;
  scanXml(raw, {
    open(element) {
      if (element.depth === 0) edit = { start: element.start, end: element.openEnd, text: startTag(raw, element, { ...element.attrs, r: at }) };
    },
  });
  return applyEdits(raw, [edit]);
}

function sheetDataXml(sheet, p, open) {
  const byRow = new Map();
  for (const k of [...sheet.cells.keys()].sort((a, b) => a - b)) {
    const r = rowOf(k);
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r).push(k);
  }
  for (const r of sheet.rows.keys()) if (!byRow.has(r)) byRow.set(r, []);
  // A shared formula whose group was disturbed is written out cell by cell.
  const broken = new Set();
  for (const [k, cell] of sheet.cells) if (cell.shared != null && (!cell.raw || cell.at !== address(rowOf(k), colOf(k)))) broken.add(cell.shared);
  const rows = [...byRow.keys()].sort((a, b) => a - b).map((r) => {
    const cells = byRow.get(r).map((k) => {
      const cell = sheet.cells.get(k);
      const at = address(r, colOf(k));
      const value = sheet.values?.get(k);
      const fresh = !cell.raw || (cell.shared != null && broken.has(cell.shared))
        || (cell.f != null && !cell.estimated && !same(value, cell.cached));
      if (fresh) return cellXml(p, at, cell, value);
      return cell.at === at ? cell.raw : readdressed(cell.raw, at);
    });
    const extra = sheet.rows.get(r);
    return `<${p}row r="${r + 1}"${extra ? ` ${extra}` : ''}${cells.length ? `>${cells.join('')}</${p}row>` : '/>'}`;
  });
  return rows.length ? `${open}${rows.join('')}</${p}sheetData>` : `${open.slice(0, -1)}/>`;
}

function colsXml(sheet, p) {
  const cols = new Set([...sheet.widths.keys(), ...sheet.colAttrs.keys()]);
  const list = [...cols].sort((a, b) => a - b).map((c) => ({ c, width: sheet.widths.get(c), rest: sheet.colAttrs.get(c) || '' }));
  const spans = [];
  for (const x of list) {
    const last = spans[spans.length - 1];
    if (last && last.max === x.c - 1 && last.width === x.width && last.rest === x.rest) last.max = x.c;
    else spans.push({ min: x.c, max: x.c, width: x.width, rest: x.rest });
  }
  const out = spans.map((s) => `<${p}col min="${s.min + 1}" max="${s.max + 1}"${s.width != null ? ` width="${s.width}" customWidth="1"` : ''}${s.rest ? ` ${s.rest}` : ''}/>`);
  out.push(...sheet.wideCols);
  return out.length ? `<${p}cols>${out.join('')}</${p}cols>` : '';
}

/** Attributes that hold cell ranges, as in `sqref="A1:B4 D2"` or `ref="C3"`. */
const RANGE_ATTRIBUTES = ['sqref', 'ref', 'activeCell', 'topLeftCell'];

/** A space-separated list of ranges moved by the sheet's inserted and deleted rows and columns. */
function movedRanges(list, sheet) {
  let ranges = list.split(/\s+/).filter(Boolean);
  for (const op of sheet.ops) {
    ranges = ranges
      .map((range) => restructure(range, { sheet: sheet.name, home: sheet.name, ...op }))
      .filter((range) => !range.includes('#REF!'));
  }
  return ranges.length ? ranges.join(' ') : 'A1';
}

/** Is `element` inside (or itself) a top-level section named `name`? */
function within(element, name) {
  for (let e = element; e; e = e.parent) if (e.depth === 1) return e.name === name;
  return false;
}

/**
 * The sheet's part, rewritten around its new cell data. Everything is worked out as edits to
 * the original text, so whatever is not edited stays exactly as the file had it:
 *   - <sheetData> is replaced by the new cell data;
 *   - <cols> is replaced, or added before the data where the file had none;
 *   - <mergeCells> is replaced, or added where the schema's order puts it;
 *   - <dimension> gets the new used range;
 *   - range attributes anywhere else (views, conditional formats, validations…) follow the rows.
 */
export function sheetPartXml(sheet) {
  const xml = sheet.xml || blankSheetXml();
  const top = sections(xml);
  const section = (name) => top.find((element) => element.name === name);
  const data = section('sheetData');
  const p = data.prefix;
  const edits = [];

  const opening = xml.slice(data.start, data.openEnd).replace(/\/>$/, '>');
  edits.push({ start: data.start, end: data.end, text: sheetDataXml(sheet, p, opening) });

  const cols = colsXml(sheet, p);
  const oldCols = section('cols');
  if (oldCols) edits.push({ start: oldCols.start, end: oldCols.end, text: cols });
  else if (cols) edits.push({ start: data.start, end: data.start, text: cols });

  const merges = sheet.merges.map((m) => `<${p}mergeCell ref="${address(m.r1, m.c1)}:${address(m.r2, m.c2)}"/>`);
  const mergeXml = merges.length ? `<${p}mergeCells count="${merges.length}">${merges.join('')}</${p}mergeCells>` : '';
  const oldMerges = section('mergeCells');
  if (oldMerges) edits.push({ start: oldMerges.start, end: oldMerges.end, text: mergeXml });
  else if (mergeXml) {
    // A sheet that had none: mergeCells goes before the first section that follows it in the schema's order.
    const next = top.find((element) => TAIL.includes(element.name));
    const at = next ? next.start : top[top.length - 1].end;
    edits.push({ start: at, end: at, text: mergeXml });
  }

  const maxR = sheet.cells.size ? sheet.maxRow() : 0;
  const maxC = sheet.cells.size ? sheet.maxCol() : 0;
  const used = maxR || maxC ? `A1:${address(maxR, maxC)}` : 'A1';

  scanXml(xml, {
    open(element) {
      if (within(element, 'sheetData') || within(element, 'mergeCells')) return;
      if (element.name === 'dimension' && element.depth === 1) {
        edits.push({ start: element.start, end: element.openEnd, text: startTag(xml, element, { ...element.attrs, ref: used }) });
        return;
      }
      const names = RANGE_ATTRIBUTES.filter((name) => name in element.attrs);
      if (!names.length || !sheet.ops?.length) return;
      const attrs = { ...element.attrs };
      for (const name of names) attrs[name] = movedRanges(attrs[name], sheet);
      edits.push({ start: element.start, end: element.openEnd, text: startTag(xml, element, attrs) });
    },
  });
  return applyEdits(xml, edits);
}

/** The bytes of the whole workbook, with what changed written in. */
export function writeWorkbook(book, { parseXml, serializeXml }) {
  const { parts } = book;
  const wb = parseXml(book.workbookXml);
  const ns = wb.documentElement.namespaceURI;
  const relsName = book.workbookPart.replace(/[^/]+$/, (n) => `_rels/${n}.rels`);
  const rels = parseXml(parts.text(relsName));
  const types = parseXml(parts.text('[Content_Types].xml'));
  const sheetsEl = wb.getElementsByTagNameNS(ns, 'sheets')[0];
  const nodes = new Map([...sheetsEl.getElementsByTagNameNS(ns, 'sheet')].map((n) => [[...n.attributes].find((a) => a.localName === 'id' && a.namespaceURI !== null)?.value, n]));
  const kept = new Set(book.sheets.map((s) => s.relId).filter(Boolean));
  let packageChanged = false; // relationships and content types: rewritten only when sheets come or go
  // Sheets deleted here: their part, relationship and content type go; their names lose their local definitions.
  for (const [id, node] of nodes) {
    if (kept.has(id) || !book.rels.get(id) || book.rels.get(id).type !== 'worksheet') continue;
    const part = book.rels.get(id).target;
    parts.remove(part);
    packageChanged = true;
    for (const rel of [...rels.getElementsByTagName('Relationship')]) if (rel.getAttribute('Id') === id) rel.parentNode.removeChild(rel);
    for (const o of [...types.getElementsByTagName('Override')]) if (o.getAttribute('PartName') === `/${part}`) o.parentNode.removeChild(o);
    node.parentNode.removeChild(node);
  }
  let sheetId = Math.max(0, ...[...sheetsEl.getElementsByTagNameNS(ns, 'sheet')].map((n) => Number(n.getAttribute('sheetId')) || 0));
  for (const sheet of book.sheets) {
    if (!sheet.relId) {
      let n = 1;
      while (parts.has(`xl/worksheets/sheet${n}.xml`)) n += 1;
      sheet.part = `xl/worksheets/sheet${n}.xml`;
      let id = 1;
      const ids = new Set([...rels.getElementsByTagName('Relationship')].map((r) => r.getAttribute('Id')));
      while (ids.has(`rId${id}`)) id += 1;
      sheet.relId = `rId${id}`;
      const rel = rels.createElementNS(rels.documentElement.namespaceURI, 'Relationship');
      rel.setAttribute('Id', sheet.relId);
      rel.setAttribute('Type', `${R}/worksheet`);
      rel.setAttribute('Target', sheet.part.replace(/^xl\//, ''));
      rels.documentElement.appendChild(rel);
      const o = types.createElementNS(types.documentElement.namespaceURI, 'Override');
      o.setAttribute('PartName', `/${sheet.part}`);
      o.setAttribute('ContentType', WS);
      types.documentElement.appendChild(o);
      const node = wb.createElementNS(ns, 'sheet');
      node.setAttribute('name', sheet.name);
      node.setAttribute('sheetId', String((sheetId += 1)));
      node.setAttributeNS(R, 'r:id', sheet.relId);
      nodes.set(sheet.relId, node);
      book.rels.set(sheet.relId, { type: 'worksheet', target: sheet.part });
      sheet.changed = true;
      packageChanged = true;
    }
    nodes.get(sheet.relId).setAttribute('name', sheet.name);
    if (sheet.changed) parts.set(sheet.part, sheetPartXml(sheet));
  }
  // The sheets in their order now, and Excel asked to work every formula out on opening.
  for (const sheet of book.sheets) sheetsEl.appendChild(nodes.get(sheet.relId));
  for (const def of [...wb.getElementsByTagNameNS(ns, 'definedName')]) {
    const mine = book.names?.get(def.getAttribute('name')?.toLowerCase());
    if (mine?.changed && def.getAttribute('localSheetId') == null) def.textContent = mine.text;
  }
  let calc = wb.getElementsByTagNameNS(ns, 'calcPr')[0];
  if (!calc) {
    calc = wb.createElementNS(ns, 'calcPr');
    const after = wb.getElementsByTagNameNS(ns, 'definedNames')[0] || sheetsEl;
    after.parentNode.insertBefore(calc, after.nextSibling);
  }
  calc.setAttribute('fullCalcOnLoad', '1');
  parts.set(book.workbookPart, serializeXml(wb));
  if (book.styles.changed && !parts.has(book.stylesPart)) {
    const rel = rels.createElementNS(rels.documentElement.namespaceURI, 'Relationship');
    rel.setAttribute('Id', 'rIdStyles');
    rel.setAttribute('Type', `${R}/styles`);
    rel.setAttribute('Target', 'styles.xml');
    rels.documentElement.appendChild(rel);
    const o = types.createElementNS(types.documentElement.namespaceURI, 'Override');
    o.setAttribute('PartName', `/${book.stylesPart}`);
    o.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml');
    types.documentElement.appendChild(o);
    packageChanged = true;
  }
  if (packageChanged) {
    parts.set(relsName, serializeXml(rels));
    parts.set('[Content_Types].xml', serializeXml(types));
  }
  if (book.styles.changed) {
    parts.set(book.stylesPart, serializeXml(book.styles.doc));
  }
  for (const sheet of book.sheets) { sheet.changed = false; sheet.xml = parts.text(sheet.part); sheet.ops = []; }
  return parts.zip();
}

