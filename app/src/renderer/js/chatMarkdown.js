/*
 * The assistant's Markdown, drawn: **bold**, *italic*, `code`, headings, lists, task boxes, quotes,
 * code blocks, tables and links. Parsed with the editor's own parser (@lezer/markdown with GFM)
 * and built as DOM nodes, never as HTML, so nothing the model writes can become markup.
 *
 * `markdownTree` is the pure half (tested): text in, a small tree out. Citations travel through
 * the parse as private-use characters (`citeToken`) and come out as the caller's own elements.
 * While a draft streams, `fade` lists the pieces still fading in (reveal.js), each with how long
 * it has been on screen, so redrawing the whole draft every frame never restarts a fade.
 */
import { parser, GFM } from '@lezer/markdown';
import { mediaTree, mediaFallback } from './assistantMedia.js';
import { isRefHref } from './refs.js';

const md = parser.configure(GFM);

const OPEN = '', CLOSE = '';
const TOKEN = /(\d+)/g;
/** A citation's place in the text: drawn by the caller as `cite(n)`. */
export const citeToken = (n) => `${OPEN}${n}${CLOSE}`;

const TAG = {
  Paragraph: 'p', Blockquote: 'blockquote', BulletList: 'ul', OrderedList: 'ol', ListItem: 'li',
  Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 'del', InlineCode: 'code',
  Table: 'table', TableHeader: 'tr', TableRow: 'tr', TableCell: 'td', Task: 'span',
  ATXHeading1: 'h1', ATXHeading2: 'h2', ATXHeading3: 'h3', ATXHeading4: 'h4', ATXHeading5: 'h5', ATXHeading6: 'h6',
  SetextHeading1: 'h1', SetextHeading2: 'h2',
};
/** Nodes whose own text, between their children, is shown. */
const INLINE = new Set(['Paragraph', 'Emphasis', 'StrongEmphasis', 'Strikethrough', 'InlineCode', 'Link', 'Image',
  'TableCell', 'Task', 'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'ATXHeading4', 'ATXHeading5', 'ATXHeading6',
  'SetextHeading1', 'SetextHeading2']);
/** Syntax, not content. */
const MARKS = new Set(['HeaderMark', 'ListMark', 'QuoteMark', 'EmphasisMark', 'CodeMark', 'CodeInfo', 'LinkMark',
  'LinkTitle', 'LinkLabel', 'StrikethroughMark', 'TableDelimiter', 'TaskMarker', 'LinkReference']);
const ENTITY = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
const SAFE = /^(https?:|mailto:)/i;

/**
 * Markdown as a tree of `{tag, attrs?, children}`, `{text, delay?}`, `{cite: n}` and `{tag: 'br'}`.
 * `fade`: [{from, to, delay}] — source ranges still fading in, and the (negative) delay that
 * resumes each fade where it is.
 */
export function markdownTree(src, { fade = [] } = {}) {
  const tree = md.parse(src);

  // Text of [a, b): soft line breaks drawn as breaks (as the model means them), with the next
  // line's indentation or quote marker dropped; split where fading pieces begin and end.
  function text(a, b) {
    const out = [];
    let cuts = [a, b];
    for (const f of fade) { if (f.from > a && f.from < b) cuts.push(f.from); if (f.to > a && f.to < b) cuts.push(f.to); }
    cuts = [...new Set(cuts)].sort((x, y) => x - y);
    for (let i = 0; i < cuts.length - 1; i++) {
      const from = cuts[i], to = cuts[i + 1];
      const delay = fade.find((f) => from >= f.from && from < f.to)?.delay;
      src.slice(from, to).split('\n').forEach((line, n) => {
        if (n) out.push({ tag: 'br', soft: true });
        for (const part of line.split(TOKEN).map((s, k) => (k % 2 ? { cite: Number(s) } : s))) {
          if (typeof part !== 'string') out.push(part);
          else if (part) out.push(delay == null ? { text: part } : { text: part, delay });
        }
      });
    }
    return out;
  }

  function children(node) {
    const out = [];
    const inline = INLINE.has(node.name);
    let pos = node.from;
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (inline && c.from > pos) out.push(...text(pos, c.from));
      const made = build(c);
      if (made) out.push(...[made].flat());
      pos = c.to;
    }
    if (inline && node.to > pos) out.push(...text(pos, node.to));
    return out;
  }

  function build(node) {
    const name = node.name;
    if (MARKS.has(name)) return null;
    if (name === 'HorizontalRule') return { tag: 'hr', children: [] };
    if (name === 'HardBreak') return { tag: 'br' };
    if (name === 'Escape') return text(node.from + 1, node.to);
    if (name === 'Entity') return { text: ENTITY[src.slice(node.from, node.to)] ?? src.slice(node.from, node.to) };
    if (name === 'URL') {                      // a bare web address (GFM); inside a Link it is the href
      if (/^(Link|Image)$/.test(node.parent?.name)) return null;
      // GFM treats private-use citation tokens as URL characters. Keep the citation outside
      // both the href and label, otherwise a real source URL opens with an encoded token suffix.
      const at = src.indexOf(OPEN, node.from);
      const end = at >= node.from && at < node.to ? at : node.to;
      const href = src.slice(node.from, end);
      const url = /^www\./i.test(href) ? `https://${href}` : href;
      const link = SAFE.test(url) ? { tag: 'a', attrs: { href: url }, children: text(node.from, end) } : text(node.from, end);
      return end < node.to ? [link, ...text(end, node.to)].flat() : link;
    }
    if (name === 'FencedCode' || name === 'CodeBlock') {
      const code = [];
      for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === 'CodeText') code.push(...text(c.from, c.to));
      const lines = code.map((x) => (x.tag === 'br' ? { text: '\n', delay: undefined } : x));
      return { tag: 'pre', children: [{ tag: 'code', children: lines }] };
    }
    if (name === 'Link' || name === 'Image' || name === 'Autolink') {
      const url = node.getChild('URL');
      const href = url && src.slice(url.from, url.to);
      if (!url) return text(node.from, node.to);          // [text] with nowhere to go: as written
      if (name === 'Autolink') return build(url);
      const label = children(node);
      if (name === 'Image' && isRefHref(href)) return { tag: 'a', attrs: { href, 'data-ref': '1', 'data-embed': '1' }, children: label };   // ![..](integra://…): a card where it stands alone
      if (name === 'Image') {
        const caption = label.filter(part => 'text' in part).map(part => part.text).join('');
        return mediaTree(href, caption) || (SAFE.test(href)
          ? { tag: 'a', attrs: { href }, children: label }
          : { tag: 'span', attrs: { class: 'md-image' }, children: label });
      }
      if (isRefHref(href)) return { tag: 'a', attrs: { href, 'data-ref': '1' }, children: label };     // opened by refs.js, never navigated
      return SAFE.test(href) ? { tag: 'a', attrs: { href }, children: label } : { tag: 'span', children: label };
    }
    if (name === 'Task') {
      const marker = node.getChild('TaskMarker');
      const done = marker && /x/i.test(src.slice(marker.from, marker.to));
      return { tag: 'span', attrs: { class: done ? 'md-task is-done' : 'md-task' }, children: trim(children(node)) };
    }
    if (name === 'OrderedList') {
      const first = node.getChild('ListItem')?.getChild('ListMark');
      const start = first ? parseInt(src.slice(first.from, first.to), 10) : 1;
      return { tag: 'ol', attrs: start > 1 ? { start: String(start) } : undefined, children: children(node) };
    }
    if (name === 'Table') {
      const rows = children(node);
      if (rows[0]) rows[0] = { ...rows[0], children: rows[0].children.map((c) => ({ ...c, tag: 'th' })) };
      return { tag: 'table', children: rows };
    }
    const tag = TAG[name];
    // HTML, comments and the like: shown as written (a block of it as its own paragraph).
    if (!tag) return /Block$/.test(name) ? { tag: 'p', children: trim(text(node.from, node.to)) } : text(node.from, node.to);
    const kids = children(node);
    return { tag, children: /^(p|h\d|td)$/.test(tag) ? trim(kids) : kids };
  }

  return children(tree.topNode);
}

/** A block's text without the spaces around it ("# Title" leaves " Title"; cells are padded). */
function trim(kids) {
  const out = kids.filter((k) => !(k.tag === 'br' && k.soft && (k === kids[0] || k === kids.at(-1))));
  const last = out.length - 1;
  if (out[0] && 'text' in out[0]) out[0] = { ...out[0], text: out[0].text.replace(/^\s+/, '') };
  if (last >= 0 && 'text' in out[last]) out[last] = { ...out[last], text: out[last].text.replace(/\s+$/, '') };
  // After a line break, the next line's indentation (or a list's continuation spaces) is not text.
  for (let i = 1; i < out.length; i++) {
    if (out[i - 1].tag === 'br' && 'text' in out[i]) out[i] = { ...out[i], text: out[i].text.replace(/^\s+/, '') };
    if (out[i].tag === 'br' && i > 0 && 'text' in out[i - 1]) out[i - 1] = { ...out[i - 1], text: out[i - 1].text.replace(/[ \t]+$/, '') };
  }
  return out.filter((k) => !('text' in k) || k.text);
}

/** The tree as DOM, into `el` (its contents replaced). `cite(n)` makes a citation's element. */
export function renderMarkdown(el, src, { cite = () => null, fade = [] } = {}) {
  const make = (node) => {
    if ('cite' in node) return cite(node.cite) || document.createTextNode('');
    if ('text' in node) {
      if (node.delay == null) return document.createTextNode(node.text);
      const span = document.createElement('span');
      span.className = 'reveal'; span.style.animationDelay = `${node.delay}ms`; span.textContent = node.text;
      return span;
    }
    const out = document.createElement(node.tag);
    for (const [k, v] of Object.entries(node.attrs || {})) out.setAttribute(k, v);
    if (node.tag === 'a' && !node.attrs?.['data-ref']) { out.target = '_blank'; out.rel = 'noreferrer'; }
    for (const child of node.children || []) out.append(make(child));
    mediaFallback(out);
    return out;
  };
  el.replaceChildren(...markdownTree(src, { fade }).map(make));
  el.classList.add('md');
}

/**
 * A draft may end inside **bold** or `code` whose closing marks have not arrived yet: close
 * them for the drawing, so the words show formatted as they come rather than jumping when the
 * marks land. Only the last paragraph is looked at; fenced code is left to the parser.
 */
export function closeDangling(text) {
  const tail = text.slice(text.lastIndexOf('\n\n') + 1);
  if (/^\s*(```|~~~)/m.test(tail)) return text;
  let out = text;
  if ((tail.match(/`/g) || []).length % 2) out += '`';
  else if ((tail.match(/\*\*/g) || []).length % 2 && !/\*\*$/.test(text)) out += '**';
  return out;
}
