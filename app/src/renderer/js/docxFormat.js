/*
 * Word's Home ribbon, as edits to the document's own XML: character formatting (font, size,
 * colour, highlight, sub/superscript, case, clearing it), paragraph formatting (alignment, indents,
 * line spacing, lists) and page setup. Each writes the property Word itself would write, in the
 * place the schema requires, and leaves every other property alone.
 *
 * Pure: works on any DOM implementation (the browser's, xmldom in the tests).
 */

import { W, layout, isW, elements, child, prefix, make } from './docxModel.js';

const set = (el, name, value) => el.setAttributeNS(W, `${prefix(el.ownerDocument)}:${name}`, String(value));
const get = (el, name) => el?.getAttributeNS(W, name) ?? null;

// The schema's order for run and paragraph properties: Word refuses a file with them out of order.
const RPR = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss',
  'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight',
  'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
const PPR = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr',
  'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi',
  'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection',
  'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'];

/** The properties element `name` (rPr, pPr) of `node`, made if missing. */
function props(node, name) {
  let pr = child(node, name);
  if (!pr) { pr = make(node.ownerDocument, name); node.insertBefore(pr, node.firstChild); }
  return pr;
}
/** Put `prop` (or nothing, for null) as `name` in `pr`, in schema order; returns the element. */
function put(pr, order, name, attrs) {
  const old = child(pr, name);
  if (old) pr.removeChild(old);
  if (attrs == null) return null;
  const el = make(pr.ownerDocument, name);
  for (const [k, v] of Object.entries(attrs)) set(el, k, v);
  const rank = order.indexOf(name);
  pr.insertBefore(el, elements(pr).find((c) => order.indexOf(c.localName) > rank || c.localName.endsWith('Change')) || null);
  return el;
}

const runOf = (node) => { let n = node; while (n && !isW(n, 'r')) n = n.parentNode; return n; };

/** Split runs so `[from, to)` of `p` is whole runs; returns them. */
export function runsIn(p, from, to) {
  splitAt(p, to);
  splitAt(p, from);
  const runs = [];
  for (const x of layout(p).pieces) if (x.len && x.start >= from && x.start + x.len <= to) { const r = runOf(x.node); if (r && !runs.includes(r)) runs.push(r); }
  return runs;
}
/** Split the run holding unit `at` in two there (a no-op at a run's edge). */
export function splitAt(p, at) {
  const piece = layout(p).pieces.find((x) => x.kind === 'text' && x.start < at && at < x.start + x.len);
  if (!piece) return;
  const t = piece.node, r = runOf(t), cutAt = at - piece.start;
  const second = r.cloneNode(false);
  const rPr = child(r, 'rPr');
  if (rPr) second.appendChild(rPr.cloneNode(true));
  const rest = t.cloneNode(false);
  rest.textContent = t.textContent.slice(cutAt);
  t.textContent = t.textContent.slice(0, cutAt);
  for (const n of [t, rest]) n.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  second.appendChild(rest);
  let n = t.nextSibling;
  while (n) { const next = n.nextSibling; second.appendChild(n); n = next; }
  r.parentNode.insertBefore(second, r.nextSibling);
}

/**
 * Character formatting over `[from, to)`: `{ font, size (points), color (hex or null), highlight
 * (Word's name or null), vertAlign ('superscript'|'subscript'|null), strike, caps }` — only the keys given.
 */
export function formatRuns(p, from, to, change) {
  if (to <= from) return;
  for (const r of runsIn(p, from, to)) {
    applyRun(props(r, 'rPr'), change);
    if (!elements(child(r, 'rPr')).length) r.removeChild(child(r, 'rPr'));
  }
}
/** The same change on the paragraph mark: what text typed into an empty paragraph starts with. */
export function formatMark(p, change) {
  const pPr = props(p, 'pPr');
  const rPr = child(pPr, 'rPr') || put(pPr, PPR, 'rPr', {});
  applyRun(rPr, change);
}
function applyRun(rPr, change) {
  if ('font' in change) put(rPr, RPR, 'rFonts', change.font ? { ascii: change.font, hAnsi: change.font, cs: change.font, eastAsia: change.font } : null);
  if ('size' in change) {
    const half = change.size ? Math.round(change.size * 2) : null;
    put(rPr, RPR, 'sz', half ? { val: half } : null);
    put(rPr, RPR, 'szCs', half ? { val: half } : null);
  }
  if ('grow' in change) {
    const now = Number(get(child(rPr, 'sz'), 'val')) || change.base * 2 || 22;
    const half = Math.max(2, Math.min(3276, now + change.grow * 2));
    put(rPr, RPR, 'sz', { val: half });
    put(rPr, RPR, 'szCs', { val: half });
  }
  if ('color' in change) put(rPr, RPR, 'color', change.color ? { val: change.color.replace('#', '').toUpperCase() } : null);
  if ('highlight' in change) put(rPr, RPR, 'highlight', change.highlight ? { val: change.highlight } : null);
  if ('vertAlign' in change) put(rPr, RPR, 'vertAlign', change.vertAlign ? { val: change.vertAlign } : null);
  if ('strike' in change) put(rPr, RPR, 'strike', change.strike ? {} : { val: 0 });
  if ('underline' in change) put(rPr, RPR, 'u', { val: change.underline || 'none' });
}

/** The word around unit `at` (letters, digits, apostrophes), as Word formats it when nothing is selected; null between words. */
export function wordAt(p, at) {
  const text = layout(p).text;
  const isWord = (c) => /[\p{L}\p{N}'’]/u.test(c || '');
  if (!isWord(text[at - 1]) && !isWord(text[at])) return null;
  let a = at, b = at;
  while (a > 0 && isWord(text[a - 1])) a -= 1;
  while (b < text.length && isWord(text[b])) b += 1;
  return [a, b];
}

/** Clear Formatting: every run property but the character style, and the paragraph back to its style. */
export function clearRuns(p, from, to) {
  for (const r of runsIn(p, from, to)) {
    const rPr = child(r, 'rPr');
    if (!rPr) continue;
    for (const c of elements(rPr)) if (!['rStyle', 'rPrChange'].includes(c.localName)) rPr.removeChild(c);
    if (!elements(rPr).length) r.removeChild(rPr);
  }
}

/** Change Case over `[from, to)`: 'upper', 'lower', 'title' or 'sentence'. The text keeps its runs. */
export function changeCase(p, from, to, how) {
  const { pieces, text } = layout(p);
  const span = text.slice(from, to);
  const out = how === 'upper' ? span.toUpperCase() : how === 'lower' ? span.toLowerCase()
    : how === 'title' ? span.toLowerCase().replace(/(^|[^\p{L}'’])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
      : span.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  if (out.length !== span.length) return; // a letter whose case changes its length (ß): left alone
  for (const x of pieces) {
    if (x.kind !== 'text') continue;
    const a = Math.max(from, x.start), b = Math.min(to, x.start + x.len);
    if (b <= a) continue;
    const value = x.node.textContent;
    x.node.textContent = value.slice(0, a - x.start) + out.slice(a - from, b - from) + value.slice(b - x.start);
  }
}

// --- paragraphs -------------------------------------------------------------------------------------
/** Alignment: 'left', 'center', 'right' or 'both' (justified); null goes back to the style's. */
export function align(p, how) { put(props(p, 'pPr'), PPR, 'jc', how ? { val: how === 'left' ? 'left' : how } : null); }
export const alignmentOf = (p) => get(child(child(p, 'pPr') || p, 'jc'), 'val');

/** Line spacing as a multiple (1, 1.15, 1.5, 2…), keeping the space before and after. */
export function lineSpacing(p, multiple) {
  const pPr = props(p, 'pPr');
  const old = child(pPr, 'spacing');
  const attrs = {};
  for (const a of ['before', 'after', 'beforeAutospacing', 'afterAutospacing']) if (get(old, a) != null) attrs[a] = get(old, a);
  if (multiple) Object.assign(attrs, { line: Math.round(multiple * 240), lineRule: 'auto' });
  put(pPr, PPR, 'spacing', Object.keys(attrs).length ? attrs : null);
}
/** Space after the paragraph, in points (Word's "Add/Remove space after paragraph"). */
export function spaceAfter(p, points) {
  const pPr = props(p, 'pPr');
  const old = child(pPr, 'spacing');
  const attrs = {};
  for (const a of ['before', 'line', 'lineRule']) if (get(old, a) != null) attrs[a] = get(old, a);
  attrs.after = Math.round(points * 20);
  put(pPr, PPR, 'spacing', attrs);
}
export const spacingOf = (p) => { const s = child(child(p, 'pPr') || p, 'spacing'); return { line: Number(get(s, 'line')) / 240 || null, after: get(s, 'after') != null ? Number(get(s, 'after')) / 20 : null }; };

/** Increase or decrease the left indent by half an inch (720 twips), as Word's buttons do; a list item changes level instead. */
export function indent(p, by) {
  const pPr = props(p, 'pPr');
  const num = child(pPr, 'numPr');
  if (num && child(num, 'ilvl')) {
    const level = Math.max(0, Math.min(8, Number(get(child(num, 'ilvl'), 'val')) + by));
    set(child(num, 'ilvl'), 'val', level);
    return;
  }
  const old = child(pPr, 'ind');
  const left = Math.max(0, (Number(get(old, 'left') ?? get(old, 'start')) || 0) + by * 720);
  const attrs = {};
  for (const a of ['right', 'end', 'hanging', 'firstLine']) if (get(old, a) != null) attrs[a] = get(old, a);
  if (left) attrs.left = left;
  put(pPr, PPR, 'ind', Object.keys(attrs).length ? attrs : null);
}

/** Make the paragraph an item of list `numId` (or not a list item, for null). */
export function setList(p, numId) {
  const pPr = props(p, 'pPr');
  if (numId == null) { put(pPr, PPR, 'numPr', null); return; }
  const numPr = put(pPr, PPR, 'numPr', {});
  const ilvl = make(p.ownerDocument, 'ilvl'); set(ilvl, 'val', 0);
  const id = make(p.ownerDocument, 'numId'); set(id, 'val', numId);
  numPr.appendChild(ilvl);
  numPr.appendChild(id);
}
export const listOf = (p) => get(child(child(child(p, 'pPr') || p, 'numPr') || p, 'numId'), 'val');

/** Start a new page before this paragraph (Word's page break, kept at a paragraph boundary). */
export function breakBefore(p, on = true) { put(props(p, 'pPr'), PPR, 'pageBreakBefore', on ? {} : null); }

// --- the page ----------------------------------------------------------------------------------------
export const PAGES = { Letter: [12240, 15840], Legal: [12240, 20160], A4: [11906, 16838], A5: [8391, 11906] };
export const MARGINS = { Normal: [1440, 1440], Narrow: [720, 720], Moderate: [1440, 1080], Wide: [1440, 2880] };

/** The body's section properties (the last section's page), made if missing. */
function section(doc) {
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  let sect = elements(body).filter((n) => isW(n, 'sectPr')).pop();
  if (!sect) { sect = make(doc, 'sectPr'); body.appendChild(sect); }
  return sect;
}
const SECT = ['headerReference', 'footerReference', 'footnotePr', 'endnotePr', 'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType',
  'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'];
export function pageOf(doc) {
  const sect = section(doc);
  const sz = child(sect, 'pgSz'), mar = child(sect, 'pgMar');
  const w = Number(get(sz, 'w')) || 12240, h = Number(get(sz, 'h')) || 15840;
  return { w, h, landscape: w > h, top: Number(get(mar, 'top')) || 1440, left: Number(get(mar, 'left')) || 1440 };
}
/** Page size (a PAGES name), orientation and margins (a MARGINS name) for the document's last section. */
export function setPage(doc, { size, landscape, margins }) {
  const sect = section(doc);
  const now = pageOf(doc);
  let [w, h] = size ? PAGES[size] : [Math.min(now.w, now.h), Math.max(now.w, now.h)];
  const turned = landscape ?? now.landscape;
  if (turned) [w, h] = [h, w];
  put(sect, SECT, 'pgSz', turned ? { w, h, orient: 'landscape' } : { w, h });
  if (margins) {
    const old = child(sect, 'pgMar');
    const [tb, lr] = MARGINS[margins];
    const attrs = { top: tb, right: lr, bottom: tb, left: lr, header: get(old, 'header') ?? 720, footer: get(old, 'footer') ?? 720, gutter: get(old, 'gutter') ?? 0 };
    put(sect, SECT, 'pgMar', attrs);
  }
}
