/*
 * The Word document on the page: docx-preview draws it, and this ties what it drew back to the
 * XML (docxModel.js).
 *
 * The document is drawn from a copy with a bookmark opening each paragraph, so each drawn
 * paragraph knows which XML paragraph it is (`data-ix`). It is then read back unit by unit —
 * text, line breaks, pictures, footnote marks — and compared with the XML's own reading. Where
 * they agree the paragraph can be edited; anywhere else (a header, a footnote, an equation, a
 * paragraph split across a page break) is shown and left alone.
 *
 * Drawn inside a shadow root: the document's styles cannot reach the app, and the app's cannot
 * reach the document.
 */

import { renderAsync, defaultOptions } from 'docx-preview';
import { ATOM, layout, paragraphs, tagged, serialize } from './docxModel.js';

const OPTIONS = {
  className: 'docx',
  inWrapper: true,
  breakPages: true,
  ignoreLastRenderedPageBreak: true,
  // Embedded fonts would need `font-src data:`; Office's usual faces are mapped in docx.css.
  ignoreFonts: true,
  renderHeaders: true,
  renderFooters: true,
  renderFootnotes: true,
  renderEndnotes: true,
  renderComments: false,
  renderChanges: false,
  // An altChunk is HTML from inside the file: never drawn.
  renderAltChunks: false,
  useBase64URL: true,
  experimental: false,
};

/** docx-preview's element builder, marking what this reading counts: line breaks and note marks. */
function h(desc) {
  const node = defaultOptions.h(desc);
  if (desc && typeof desc === 'object' && !(desc instanceof Node)) {
    if (desc.tagName === 'br') node.dataset.unit = '\n';
    // A footnote or endnote mark: a number drawn by docx-preview, one unit in the XML.
    else if (desc.tagName === 'sup' && desc.children?.length === 1 && typeof desc.children[0] === 'string') node.dataset.unit = ATOM;
  }
  return node;
}

const isAtom = (n) => n.nodeType === 1 && (n.dataset?.unit === ATOM || n.localName === 'img' || n.localName === 'svg');

/** The drawn paragraph's units: `[{ node, start, len, text }]` and the whole string. */
export function domUnits(p) {
  const items = [];
  let text = '';
  const walk = (node) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { items.push({ node: c, start: text.length, len: c.data.length, text: true }); text += c.data; }
      else if (c.nodeType !== 1) continue;
      else if (isAtom(c)) { items.push({ node: c, start: text.length, len: 1 }); text += ATOM; }
      else if (c.localName === 'br') {
        // Only docx-preview's breaks count; one the browser adds to hold a caret in an empty line does not.
        if (c.dataset.unit) { items.push({ node: c, start: text.length, len: 1 }); text += '\n'; }
      } else walk(c);
    }
  };
  walk(p);
  return { items, text };
}

/** The unit offset in paragraph `p` of the DOM point (`node`, `offset`). */
export function offsetOf(p, node, offset) {
  const range = p.ownerDocument.createRange();
  range.setStart(p, 0);
  range.setEnd(node, offset);
  let at = 0;
  for (const item of domUnits(p).items) {
    if (item.node === node) return at + offset;
    if (range.intersectsNode(item.node)) at += item.len; else break;
  }
  return at;
}

/** The DOM point for unit offset `at` in paragraph `p`. */
export function pointAt(p, at) {
  const { items } = domUnits(p);
  for (const item of items) {
    if (item.text && at >= item.start && at <= item.start + item.len) return { node: item.node, offset: at - item.start };
    const parent = item.node.parentNode, index = Array.prototype.indexOf.call(parent.childNodes, item.node);
    if (!item.text && at === item.start) return { node: parent, offset: index };
    if (!item.text && at === item.start + 1 && item === items.at(-1)) return { node: parent, offset: index + 1 };
  }
  return { node: p, offset: items.length ? p.childNodes.length : 0 };
}

/**
 * docx-preview gives the document's run formatting (its default font and size, a heading style's
 * size) to `span`s only. Text typed into an empty paragraph sits in the paragraph itself until the
 * page is drawn again, and showed in the app's font meanwhile; every `… span` rule is given to the
 * paragraph too, where it only reaches such text (a real run's own rules still win).
 */
export function withParagraphRuns(css) {
  const extra = [];
  for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(',').map((x) => x.trim()).filter((x) => /\sspan$/.test(x)).map((x) => x.replace(/\s+span$/, ''));
    if (selectors.length) extra.push(`${selectors.join(', ')} {${m[2]}}`);
  }
  return extra.length ? `${css}\n${extra.join('\n')}` : css;
}

/**
 * Draw `doc` into `host` (a shadow root's container). Resolves to `{ paras, xml }`: the editable
 * drawn paragraphs by index, and the XML paragraphs those indexes name — one pair, swapped in
 * together, so the page and the XML never disagree about which paragraph is which.
 */
export async function draw(host, { parts, doc, source }) {
  const view = parts.withParts({ 'word/document.xml': serialize(tagged(doc), source) });
  const body = document.createElement('div');
  const styles = document.createElement('div');
  await renderAsync(view, body, styles, { ...OPTIONS, h });
  const xml = paragraphs(doc);
  const paras = new Map();
  for (const mark of body.querySelectorAll('span[id^="_ixp"]')) {
    const ix = Number(mark.id.slice(4));
    const p = mark.closest('p');
    mark.remove();
    if (!p || p.dataset.ix) continue;
    p.dataset.ix = String(ix);
    const model = xml[ix] && layout(xml[ix]);
    if (model?.ok && model.text === domUnits(p).text) paras.set(ix, p);
  }
  // The page is one editing host (docxReader.js), so the caret and a selection cross paragraphs.
  for (const p of body.querySelectorAll('p')) {
    if (paras.get(Number(p.dataset.ix)) !== p) { p.contentEditable = 'false'; continue; }
    // An empty paragraph needs something to hold the caret; this break is not counted.
    if (!p.firstChild) p.append(document.createElement('br'));
  }
  // Headers, footers and notes: shown, never edited.
  for (const part of body.querySelectorAll('header, footer, ol')) part.contentEditable = 'false';
  for (const style of styles.querySelectorAll('style')) style.textContent = withParagraphRuns(style.textContent);
  host.replaceChildren(...styles.childNodes, ...body.childNodes);
  return { paras, xml };
}
