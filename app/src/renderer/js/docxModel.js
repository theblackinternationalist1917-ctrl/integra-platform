/*
 * A Word document's body, edited where it stands.
 *
 * The file's own XML (word/document.xml) is the document. Every edit is made on it directly —
 * text into the run it was typed in, a new paragraph as a copy of the one it was split from —
 * so what Integra does not understand (comments, tracked changes, fields, content controls,
 * anything newer than this code) is carried through untouched instead of being converted
 * away and back.
 *
 * A paragraph is read as a string of units: the characters of its text, and one character for
 * each thing inline with them (a tab, a line break, a picture, a footnote mark). docxView.js
 * reads the rendered paragraph the same way; a paragraph is editable only where the two agree,
 * so a part of a document this reading gets wrong is shown, never changed.
 *
 * Pure: works on any DOM implementation (the browser's, xmldom in the tests).
 */

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML = 'http://www.w3.org/XML/1998/namespace';
export const ATOM = '￼';
export const TAB = ' '; // how docx-preview draws a tab
const BAD = '￾'; // never rendered: a paragraph holding it is never editable

export const isW = (n, name) => n?.nodeType === 1 && n.namespaceURI === W && (!name || n.localName === name);
export const elements = (n) => Array.from(n.childNodes).filter((c) => c.nodeType === 1);
export const child = (n, name) => elements(n).find((c) => isW(c, name));
const hasText = (n) => n.getElementsByTagNameNS(W, 't').length > 0 || n.getElementsByTagNameNS(W, 'drawing').length > 0;
export const prefix = (doc) => doc.documentElement.lookupPrefix(W) || 'w';
export const make = (doc, name) => doc.createElementNS(W, `${prefix(doc)}:${name}`);
export const setVal = (el, value) => el.setAttributeNS(W, `${prefix(el.ownerDocument)}:val`, value);

/** Every paragraph in the document, in order (the index is a paragraph's name in the view). */
export const paragraphs = (doc) => Array.from(doc.getElementsByTagNameNS(W, 'p'));

// Inside a paragraph: what is read through, what is skipped as never shown.
const CONTAINERS = new Set(['hyperlink', 'smartTag', 'ins']);
const HIDDEN = new Set(['del', 'moveFrom', 'pPr']);

/**
 * `{ text, pieces, ok }` for a paragraph. A piece is `{ node, kind: 'text'|'atom', start, len }`;
 * `ok` is false when the paragraph holds something this reading cannot place.
 */
export function layout(p) {
  const pieces = [];
  let text = '';
  let pageBreak = false;
  const push = (node, kind, value) => {
    if (pageBreak && value) text += BAD; // docx-preview splits the paragraph at a page break
    pieces.push({ node, kind, start: text.length, len: value.length });
    text += value;
  };
  const run = (r) => {
    const parts = elements(r);
    if (parts.some((c) => isW(c, 'fldChar') || isW(c, 'instrText'))) return; // a field's code: not shown
    for (const c of parts) {
      if (!isW(c)) { if (hasText(c)) text += BAD; continue; }
      const name = c.localName;
      if (name === 't') push(c, 'text', c.textContent);
      else if (name === 'tab') push(c, 'atom', TAB);
      else if (name === 'br') {
        const type = c.getAttributeNS(W, 'type');
        if (!type || type === 'textWrapping') push(c, 'atom', '\n');
        else if (type === 'page') pageBreak = true;
      } else if (name === 'sym') push(c, 'atom', String.fromCharCode(parseInt(c.getAttributeNS(W, 'char'), 16) || 0xfffd));
      else if (['drawing', 'pict', 'footnoteReference', 'endnoteReference'].includes(name)) push(c, 'atom', ATOM);
      else if (hasText(c)) text += BAD;
    }
  };
  const walk = (node) => {
    for (const c of elements(node)) {
      if (isW(c, 'r')) run(c);
      else if (isW(c) && CONTAINERS.has(c.localName)) walk(c);
      else if (isW(c, 'sdt')) { const content = child(c, 'sdtContent'); if (content) walk(content); }
      else if (isW(c) && HIDDEN.has(c.localName)) continue;
      else if (hasText(c) || !isW(c) && c.localName.startsWith('oMath')) text += BAD;
    }
  };
  walk(p);
  return { text, pieces, ok: !text.includes(BAD) };
}

const runOf = (node) => { let n = node; while (n && !isW(n, 'r')) n = n.parentNode; return n; };
const preserve = (t) => t.setAttributeNS(XML, 'xml:space', 'preserve');

/** Run properties for new text where there is no run to copy: the paragraph mark's, without its revision marks. */
function markProps(p) {
  const mark = child(child(p, 'pPr') || p, 'rPr');
  if (!mark || !isW(mark.parentNode, 'pPr')) return null;
  const rPr = make(p.ownerDocument, 'rPr');
  for (const c of elements(mark)) if (!['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].includes(c.localName)) rPr.appendChild(c.cloneNode(true));
  return rPr;
}

/** Replace units `[start, end)` of paragraph `p` with `insert` (plain text). */
export function replaceText(p, start, end, insert = '') {
  for (const piece of layout(p).pieces) {
    const from = Math.max(start, piece.start) - piece.start;
    const to = Math.min(end, piece.start + piece.len) - piece.start;
    if (to <= from) continue;
    if (piece.kind === 'atom') piece.node.parentNode.removeChild(piece.node);
    else { const value = piece.node.textContent; piece.node.textContent = value.slice(0, from) + value.slice(to); preserve(piece.node); }
  }
  if (!insert) return;
  const doc = p.ownerDocument;
  const { pieces } = layout(p);
  const texts = pieces.filter((x) => x.kind === 'text');
  // Typing continues the formatting before it, as in Word; at a paragraph's start, the text after it.
  const target = texts.find((x) => x.start < start && start <= x.start + x.len)
    || texts.find((x) => x.start === start && x.len === 0)
    || texts.find((x) => x.start === start);
  if (target) {
    const value = target.node.textContent, at = start - target.start;
    target.node.textContent = value.slice(0, at) + insert + value.slice(at);
    preserve(target.node);
    return;
  }
  const t = make(doc, 't');
  t.textContent = insert;
  preserve(t);
  place(p, pieces, start, t);
}

/** Put a new run child (text, tab, break) at a unit position between pieces. */
function place(p, pieces, at, node) {
  const before = pieces.find((x) => x.start + x.len === at);
  const after = pieces.find((x) => x.start === at);
  if (before) before.node.parentNode.insertBefore(node, before.node.nextSibling);
  else if (after) after.node.parentNode.insertBefore(node, after.node);
  else {
    const r = make(p.ownerDocument, 'r');
    const rPr = markProps(p);
    if (rPr) r.appendChild(rPr);
    r.appendChild(node);
    p.appendChild(r);
  }
}

/** A tab (`'tab'`) or a line break (`'br'`) at unit `at`, in the run there. */
export function insertInline(p, at, name) {
  const node = make(p.ownerDocument, name);
  const inside = layout(p).pieces.find((x) => x.kind === 'text' && x.start < at && at < x.start + x.len);
  if (inside) { const next = cut(p, at, (n) => isW(n.parentNode, 'r')); next.parentNode.insertBefore(node, next); return; }
  place(p, layout(p).pieces, at, node);
}

/**
 * Cut the tree at unit `at`: text split, then each element around it split, up to the point
 * `stop(node)` says to. Returns the first node after the cut (null if nothing follows).
 */
function cut(p, at, stop) {
  const { pieces } = layout(p);
  const inside = pieces.find((x) => x.kind === 'text' && x.start < at && at < x.start + x.len);
  let next;
  if (inside) {
    const t = inside.node, value = t.textContent, rest = t.cloneNode(false);
    t.textContent = value.slice(0, at - inside.start);
    rest.textContent = value.slice(at - inside.start);
    preserve(t); preserve(rest);
    t.parentNode.insertBefore(rest, t.nextSibling);
    next = rest;
  } else next = pieces.find((x) => x.start >= at)?.node || null;
  if (!next) return null;
  while (!stop(next)) {
    const parent = next.parentNode;
    // At the start of its parent already: the cut is before the parent, nothing to split.
    if (elements(parent).find((c) => !c.localName.endsWith('Pr')) === next) { next = parent; continue; }
    const copy = parent.cloneNode(false);
    for (const c of elements(parent)) { if (c === next) break; if (c.localName.endsWith('Pr')) copy.appendChild(c.cloneNode(true)); }
    while (next) { const following = next.nextSibling; copy.appendChild(next); next = following; }
    parent.parentNode.insertBefore(copy, parent.nextSibling);
    next = copy;
  }
  return next;
}

/** Split paragraph `p` at unit `at`; returns the new paragraph after it. `nextStyle(id)` is Word's "style for the following paragraph". */
export function splitParagraph(p, at, nextStyle = () => undefined) {
  const doc = p.ownerDocument;
  const atEnd = at >= layout(p).text.length;
  let first = cut(p, at, (n) => n.parentNode === p);
  const q = make(doc, 'p');
  const pPr = child(p, 'pPr');
  if (pPr) {
    const copy = pPr.cloneNode(true);
    q.appendChild(copy);
    // A section ends at its last paragraph, which is now the new one.
    const sect = child(pPr, 'sectPr');
    if (sect) pPr.removeChild(sect);
    for (const change of [child(copy, 'pPrChange')]) if (change) copy.removeChild(change);
    const style = child(copy, 'pStyle');
    const next = style && atEnd ? nextStyle(style.getAttributeNS(W, 'val')) : undefined;
    if (next === null) copy.removeChild(style);
    else if (next) setVal(style, next);
    if (!elements(copy).length) q.removeChild(copy);
  }
  while (first) { const following = first.nextSibling; q.appendChild(first); first = following; }
  p.parentNode.insertBefore(q, p.nextSibling);
  return q;
}

/** Join paragraph `q` onto the end of `p` (q follows p). An empty first paragraph takes the second's formatting. */
export function mergeParagraphs(p, q) {
  const doc = p.ownerDocument;
  const pPr = child(p, 'pPr'), qPr = child(q, 'pPr');
  const empty = !layout(p).pieces.length;
  if (empty && qPr) {
    const keep = pPr && child(pPr, 'sectPr');
    const copy = qPr.cloneNode(true);
    if (pPr) p.replaceChild(copy, pPr); else p.insertBefore(copy, p.firstChild);
    const theirs = child(copy, 'sectPr');
    if (keep && !theirs) copy.appendChild(keep);
  } else if (qPr && child(qPr, 'sectPr') && !(pPr && child(pPr, 'sectPr'))) {
    let target = pPr;
    if (!target) { target = make(doc, 'pPr'); p.insertBefore(target, p.firstChild); }
    const change = child(target, 'pPrChange');
    target.insertBefore(child(qPr, 'sectPr'), change || null);
  }
  for (const c of Array.from(q.childNodes)) if (!isW(c, 'pPr')) p.appendChild(c);
  q.parentNode.removeChild(q);
}

/**
 * Delete from (`a`, unit `from`) to (`b`, unit `to`) across paragraphs. Only between paragraphs
 * side by side in one place (the body, or one table cell): false, and nothing changed, otherwise.
 */
export function deleteAcross(a, from, b, to) {
  if (a === b) { replaceText(a, from, to); return true; }
  if (a.parentNode !== b.parentNode) return false;
  const between = [];
  for (let n = a.nextSibling; n !== b; n = n.nextSibling) {
    if (!n) return false;
    if (n.nodeType !== 1) continue;
    if (isW(n, 'p') ? child(child(n, 'pPr') || n, 'sectPr') : hasText(n) || isW(n, 'tbl') || isW(n, 'sdt')) return false;
    between.push(n);
  }
  if (child(child(a, 'pPr') || a, 'sectPr')) return false;
  replaceText(b, 0, to);
  replaceText(a, from, layout(a).text.length);
  for (const n of between) n.parentNode.removeChild(n);
  mergeParagraphs(a, b);
  return true;
}

// Run properties in the order the schema requires (Word refuses a file with them out of order).
const RPR = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss',
  'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight',
  'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
export const MARKS = { bold: ['b', '1', '0'], italic: ['i', '1', '0'], underline: ['u', 'single', 'none'], strike: ['strike', '1', '0'] };

function setRunProp(r, name, value) {
  const doc = r.ownerDocument;
  let rPr = child(r, 'rPr');
  if (!rPr) { rPr = make(doc, 'rPr'); r.insertBefore(rPr, r.firstChild); }
  const old = child(rPr, name);
  if (old) rPr.removeChild(old);
  const prop = make(doc, name);
  if (value !== '1') setVal(prop, value);
  const rank = RPR.indexOf(name);
  const after = elements(rPr).find((c) => RPR.indexOf(c.localName) > rank || c.localName === 'rPrChange');
  rPr.insertBefore(prop, after || null);
}

/** Bold, italic, underline or strike on (`on`) or off over units `[from, to)` of `p`. */
export function setMark(p, from, to, mark, on) {
  const [name, yes, no] = MARKS[mark];
  if (to <= from) return;
  const isRun = (n) => isW(n, 'r');
  cut(p, to, isRun);
  cut(p, from, isRun);
  const runs = new Set();
  for (const x of layout(p).pieces) if (x.len && x.start >= from && x.start + x.len <= to) runs.add(runOf(x.node));
  for (const r of runs) setRunProp(r, name, on ? yes : no);
}

/** The paragraph's style id, or null for the document's default. */
export const styleOf = (p) => child(child(p, 'pPr') || p, 'pStyle')?.getAttributeNS(W, 'val') || null;

export function setStyle(p, id) {
  const doc = p.ownerDocument;
  let pPr = child(p, 'pPr');
  if (!pPr) { if (!id) return; pPr = make(doc, 'pPr'); p.insertBefore(pPr, p.firstChild); }
  const old = child(pPr, 'pStyle');
  if (old) pPr.removeChild(old);
  if (!id) { if (!elements(pPr).length) p.removeChild(pPr); return; }
  const style = make(doc, 'pStyle');
  setVal(style, id);
  pPr.insertBefore(style, pPr.firstChild);
}

/**
 * The paragraph styles a document offers, as Word's gallery does (its quick styles), and each
 * one's style for the following paragraph. `{ list: [{ id, name }], next(id), defaultId }`.
 */
export function readStyles(stylesDoc) {
  const all = stylesDoc ? Array.from(stylesDoc.getElementsByTagNameNS(W, 'style')).filter((s) => s.getAttributeNS(W, 'type') === 'paragraph') : [];
  const val = (s, name) => child(s, name)?.getAttributeNS(W, 'val');
  const nice = (name) => name.charAt(0).toUpperCase() + name.slice(1);
  const byId = new Map(all.map((s) => [s.getAttributeNS(W, 'styleId'), s]));
  const def = all.find((s) => ['1', 'true', 'on'].includes(s.getAttributeNS(W, 'default')));
  const defaultId = def?.getAttributeNS(W, 'styleId') || null;
  const list = all.filter((s) => s === def || (child(s, 'qFormat') && !child(s, 'semiHidden') && !child(s, 'hidden')))
    .map((s) => ({ id: s.getAttributeNS(W, 'styleId'), name: nice(val(s, 'name') || s.getAttributeNS(W, 'styleId')) }));
  return {
    list,
    defaultId,
    next(id) {
      const to = byId.has(id) ? val(byId.get(id), 'next') : undefined;
      if (!to || to === id) return undefined;
      return to === defaultId ? null : to;
    },
  };
}

/**
 * Word's own page breaks, from when it last laid the document out (`lastRenderedPageBreak`),
 * moved to the nearer paragraph boundary as a break before that paragraph. docx-preview does not
 * lay out pages itself, and a break drawn mid-paragraph would split the paragraph in two on the
 * page, and so make it uneditable; at a boundary the pages come out close to Word's.
 */
function pageBreaks(doc) {
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  for (const p of body ? elements(body).filter((n) => isW(n, 'p')) : []) {
    const marks = Array.from(p.getElementsByTagNameNS(W, 'lastRenderedPageBreak'));
    if (!marks.length) continue;
    let before = 0, total = 0, seen = false;
    const walk = (n) => {
      for (const c of elements(n)) {
        if (c === marks[0]) seen = true;
        if (isW(c, 't')) { total += c.textContent.length; if (!seen) before += c.textContent.length; } else walk(c);
      }
    };
    walk(p);
    for (const mark of marks) mark.parentNode.removeChild(mark);
    let next = p.nextSibling;
    while (next && next.nodeType !== 1) next = next.nextSibling;
    const target = before * 2 <= total || !isW(next, 'p') ? p : next;
    if (!before && target === p && p === elements(body)[0]) continue;
    let pPr = child(target, 'pPr');
    if (!pPr) { pPr = make(doc, 'pPr'); target.insertBefore(pPr, target.firstChild); }
    if (!child(pPr, 'pageBreakBefore')) pPr.appendChild(make(doc, 'pageBreakBefore'));
  }
}

/**
 * The copy of the document the page is drawn from: a bookmark `_ixp<i>` opening paragraph i (the
 * view finds each paragraph by it), and Word's page breaks at paragraph boundaries.
 */
export function tagged(doc) {
  const copy = doc.cloneNode(true);
  pageBreaks(copy);
  paragraphs(copy).forEach((p, i) => {
    const mark = make(copy, 'bookmarkStart');
    mark.setAttributeNS(W, `${prefix(copy)}:id`, String(2000000000 + i));
    mark.setAttributeNS(W, `${prefix(copy)}:name`, `_ixp${i}`);
    const pPr = child(p, 'pPr');
    p.insertBefore(mark, pPr ? pPr.nextSibling : p.firstChild);
  });
  return copy;
}

/** XML text for a part, keeping the declaration the file had. */
export function serialize(doc, original, Serializer = globalThis.XMLSerializer) {
  const declaration = /^\s*<\?xml[^>]*\?>/.exec(original)?.[0].trim() || '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return `${declaration}\r\n${new Serializer().serializeToString(doc.documentElement)}`;
}
