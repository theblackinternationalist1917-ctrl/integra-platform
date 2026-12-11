/*
 * A text box's contents read back from the page after editing: the paragraphs and runs the
 * browser's editing left (a block per line, b/i/u, a colour), as the deck's own data. What the
 * browser may add that the deck does not hold (fonts, sizes, pasted markup) is dropped.
 */

const BLOCK = /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|UL|OL)$/;
const STYLE_KEYS = ['b', 'i', 'u', 'color'];

/** `{ runs: [{ text, b, i, u, color }] }[]` from an edited box's body. */
export function readParas(body) {
  const paras = [];
  let current = null;
  const open = () => { current = { runs: [] }; paras.push(current); };
  const push = (text, style) => {
    text = text.replace(/\u200b/g, '');
    if (!text) return;
    if (!current) open();
    const last = current.runs[current.runs.length - 1];
    if (last && STYLE_KEYS.every((k) => (last[k] || null) === (style[k] || null))) last.text += text;
    else current.runs.push({ text, ...style });
  };
  const inline = (node, style) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { push(child.data, style); continue; }
      if (child.nodeType !== 1) continue;
      if (child.tagName === 'BR') { if (child.nextSibling) open(); continue; } // a block's trailing <br> only holds an empty line
      if (BLOCK.test(child.tagName)) { block(child, style); continue; }
      inline(child, styleOf(child, style));
    }
  };
  const block = (node, style) => { open(); inline(node, styleOf(node, style)); current = null; };
  for (const child of body.childNodes) {
    if (child.nodeType === 1 && BLOCK.test(child.tagName)) block(child, {});
    else if (child.nodeType === 1 && child.tagName === 'BR') open();
    else { if (!current) open(); inline({ childNodes: [child] }, {}); }
  }
  return paras.length ? paras : [{ runs: [] }];
}

function styleOf(node, style) {
  const next = { ...style };
  const tag = node.tagName, css = node.style || {};
  if (tag === 'B' || tag === 'STRONG' || Number(css.fontWeight) >= 600 || css.fontWeight === 'bold') next.b = true;
  else if (css.fontWeight) delete next.b; // the browser turns bold off with font-weight: normal inside it
  if (tag === 'I' || tag === 'EM' || css.fontStyle === 'italic') next.i = true;
  else if (css.fontStyle === 'normal') delete next.i;
  if (tag === 'U' || /underline/.test(css.textDecoration || '')) next.u = true;
  else if (/none/.test(css.textDecoration || '')) delete next.u;
  const c = hex(node.getAttribute?.('color') || css.color || '');
  if (c) next.color = c;
  return next;
}

/** `#rrggbb` from a CSS colour (`rgb(…)` or a hex), or null. */
export function hex(value) {
  const v = String(value).trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  return m ? `#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : null;
}

/** A presentation as the assistant and the vault search read it: each slide one page, its boxes' text and then its notes. */
export async function deckPages(api, path) {
  const { clean } = await import('./deckModel.js');
  const file = await api.slidesFile.read(path);
  const deck = clean(JSON.parse(new TextDecoder().decode(file.bytes)));
  const pages = deck.slides.map((slide, i) => {
    const texts = slide.elements.filter((e) => e.type === 'text').map((e) => e.paras.map((p) => p.runs.map((r) => r.text).join('')).join('\n')).filter((t) => t.trim());
    return [`Slide ${i + 1}`, ...texts, ...(slide.notes.trim() ? [`Notes: ${slide.notes.trim()}`] : [])].join('\n');
  });
  return { pages, mtimeMs: file.mtimeMs, size: file.size };
}
