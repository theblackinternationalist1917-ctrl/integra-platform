'use strict';
/*
 * Tables from files (plan 02 §5.3, `atlasTabular`): CSV/TSV and the values of an XLSX workbook. Used by file imports
 * now and by recipes (Q10), so both read data the same checked way. Hostile input throughout: sizes are capped, the
 * workbook is unzipped with per-entry limits, and XML is read with a streaming parser that never resolves entities.
 */
const { unzipSync } = require('fflate');
const { Parser } = require('htmlparser2');

const MAX_ROWS = 100000;
const MAX_COLS = 200;
const MAX_CELL = 4000;
const MAX_UNZIPPED = 200 * 1024 * 1024;

/** RFC 4180 CSV with the given separator: quoted fields, doubled quotes, CRLF or LF. */
function parseCsv(text, sep = ',') {
  const rows = [];
  let row = [], field = '', quoted = false, i = 0;
  const s = String(text).replace(/^\uFEFF/, '');
  const push = () => { row.push(field.length > MAX_CELL ? field.slice(0, MAX_CELL) : field); field = ''; };
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i += 1; continue; }
      field += c; i += 1; continue;
    }
    if (c === '"' && field === '') { quoted = true; i += 1; continue; }
    if (c === sep) { push(); i += 1; continue; }
    if (c === '\n' || c === '\r') {
      push(); if (row.length > MAX_COLS) row.length = MAX_COLS; rows.push(row); row = [];
      if (rows.length >= MAX_ROWS) break;
      i += c === '\r' && s[i + 1] === '\n' ? 2 : 1; continue;
    }
    field += c; i += 1;
  }
  if (field !== '' || row.length) { push(); rows.push(row); }
  return rows.filter((r) => r.some((f) => f !== ''));
}

/** The separator that splits the first lines into the same number of fields, most fields first. */
function sniff(text) {
  const sample = String(text).slice(0, 64 * 1024);
  let best = ',', bestCount = 1;
  for (const sep of [',', ';', '\t', '|']) {
    const counts = parseCsv(sample, sep).slice(0, 10).map((r) => r.length);
    if (counts.length && counts.every((n) => n === counts[0]) && counts[0] > bestCount) { best = sep; bestCount = counts[0]; }
  }
  return best;
}

function unzipChecked(bytes) {
  let total = 0;
  return unzipSync(new Uint8Array(bytes), {
    filter: (f) => {
      if (f.originalSize > MAX_UNZIPPED) throw new Error('A part of this workbook is too large');
      total += f.originalSize;
      if (total > MAX_UNZIPPED) throw new Error('This workbook is too large');
      return /^(xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml|_rels\/workbook\.xml\.rels))$/.test(f.name);
    },
  });
}

/** Walk XML with callbacks; DOCTYPEs are refused. */
function scan(xml, { open = () => {}, close = () => {}, text = () => {} }) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Workbook XML with entities is not read');
  const p = new Parser({ onopentag: (n, a) => open(n.replace(/^.*:/, ''), a), onclosetag: (n) => close(n.replace(/^.*:/, '')), ontext: text }, { xmlMode: true, decodeEntities: true });
  p.write(xml); p.end();
}

const colIndex = (ref) => { let n = 0; for (const ch of String(ref).replace(/\d+$/, '')) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64); return n - 1; };

/** XLSX → [{ name, rows: [[cell text]] }], values only (formulas give their cached values). */
function readXlsx(bytes) {
  const files = unzipChecked(bytes);
  const text = (name) => (files[name] ? Buffer.from(files[name]).toString('utf8') : null);
  const strings = [];
  if (text('xl/sharedStrings.xml')) {
    let cur = null;
    scan(text('xl/sharedStrings.xml'), { open: (n) => { if (n === 'si') cur = ''; }, text: (t) => { if (cur !== null) cur += t; }, close: (n) => { if (n === 'si') { strings.push(cur.slice(0, MAX_CELL)); cur = null; } } });
  }
  const rels = new Map();
  if (text('xl/_rels/workbook.xml.rels')) scan(text('xl/_rels/workbook.xml.rels'), { open: (n, a) => { if (n === 'Relationship') rels.set(a.Id, a.Target.replace(/^\/?(xl\/)?/, 'xl/')); } });
  const sheets = [];
  if (!text('xl/workbook.xml')) throw new Error('This is not a spreadsheet');
  scan(text('xl/workbook.xml'), { open: (n, a) => { if (n === 'sheet') sheets.push({ name: String(a.name || `Sheet ${sheets.length + 1}`).slice(0, 100), part: rels.get(a['r:id'] || Object.entries(a).find(([k]) => /:id$/.test(k))?.[1]) }); } });
  return sheets.filter((s) => s.part && text(s.part)).map((s) => {
    const rows = []; let row = null, col = 0, type = '', value = null, inV = false;
    scan(text(s.part), {
      open: (n, a) => {
        if (n === 'row') { row = []; }
        else if (n === 'c') { col = a.r ? colIndex(a.r) : (row ? row.length : 0); type = a.t || ''; value = ''; }
        else if (n === 'v' || n === 't') inV = true;
      },
      text: (t) => { if (inV) value += t; },
      close: (n) => {
        if (n === 'v' || n === 't') inV = false;
        else if (n === 'c' && row && col < MAX_COLS) { while (row.length < col) row.push(''); row[col] = type === 's' ? (strings[Number(value)] ?? '') : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : String(value ?? '').slice(0, MAX_CELL); }
        else if (n === 'row' && row) { if (rows.length < MAX_ROWS && row.some((x) => x !== '')) rows.push(row); row = null; }
      },
    });
    return { name: s.name, rows };
  });
}

/** Rows of cells → { headers, records } with the first row as headers (blank or repeated names made unique). */
function asRecords(rows) {
  const [first = [], ...rest] = rows;
  const seen = new Map();
  const headers = first.map((h, i) => {
    let name = String(h || '').trim() || `Column ${i + 1}`;
    if (seen.has(name)) { seen.set(name, seen.get(name) + 1); name = `${name} (${seen.get(name)})`; } else seen.set(name, 1);
    return name;
  });
  const width = Math.max(headers.length, ...rest.map((r) => r.length));
  while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
  return { headers, records: rest.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? '']))) };
}

module.exports = { parseCsv, sniff, readXlsx, asRecords, MAX_ROWS };
