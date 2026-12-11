'use strict';
/*
 * A small CSS selector engine over htmlparser2's DOM, for recipes that read list pages (plan 02 §5.5 `html-list`).
 * Supports what list pages need — tag, #id, .class, [attr], [attr=v], [attr*=v], [attr^=v], descendant (space) and
 * child (>) combinators, comma groups — and nothing that could run code. A pick is `selector@attr`, `selector@text`
 * (the default), or `selector@text[]` (every match, joined with "; ").
 */
const { parseDocument } = require('htmlparser2');
const { textContent, getChildren } = require('domutils');

const elementsOf = (node) => (getChildren(node) || []).filter((c) => c.type === 'tag' || c.type === 'script' || c.type === 'style');

function parseCompound(text) {
  const out = { tag: null, id: null, classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:([*^$]?=)["']?([^"'\]]*)["']?)?\]/g;
  let m, consumed = 0;
  while ((m = re.exec(text))) {
    if (m.index !== consumed) throw new Error(`Unsupported selector: ${text}`);
    consumed = re.lastIndex;
    if (m[1]) out.tag = m[1].toLowerCase(); else if (m[2]) out.id = m[2]; else if (m[3]) out.classes.push(m[3]); else out.attrs.push({ name: m[4].toLowerCase(), op: m[5] || null, value: m[6] ?? '' });
  }
  if (consumed !== text.length || !text) throw new Error(`Unsupported selector: ${text}`);
  return out;
}

function parseSelector(selector) {
  return String(selector).split(',').map((group) => {
    const steps = []; let combinator = ' ';
    for (const token of group.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/)) {
      if (token === '>') { combinator = '>'; continue; }
      steps.push({ combinator, compound: parseCompound(token) }); combinator = ' ';
    }
    return steps;
  });
}

function matches(el, c) {
  if (c.tag && el.name !== c.tag) return false;
  const a = el.attribs || {};
  if (c.id && a.id !== c.id) return false;
  const classes = String(a.class || '').split(/\s+/);
  if (c.classes.some((k) => !classes.includes(k))) return false;
  for (const { name, op, value } of c.attrs) {
    const v = a[name];
    if (v == null) return false;
    if (op === '=' && v !== value) return false;
    if (op === '*=' && !v.includes(value)) return false;
    if (op === '^=' && !v.startsWith(value)) return false;
    if (op === '$=' && !v.endsWith(value)) return false;
  }
  return true;
}

function descendants(node, out = []) { for (const c of elementsOf(node)) { out.push(c); descendants(c, out); } return out; }

/** Every element under `root` matching `selector`, in document order. */
function selectAll(root, selector) {
  const found = new Set();
  for (const steps of parseSelector(selector)) {
    let current = [root];
    for (const { combinator, compound } of steps) {
      const next = new Set();
      for (const node of current) for (const el of (combinator === '>' ? elementsOf(node) : descendants(node))) if (matches(el, compound)) next.add(el);
      current = [...next];
    }
    for (const el of current) found.add(el);
  }
  const order = descendants(root);
  return order.filter((el) => found.has(el));
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 4000);

/** The value a pick names, from `root`: text by default, an attribute after `@`, every match with `@text[]`. */
function pick(root, spec, baseUrl = null) {
  const [selector, what = 'text'] = String(spec).split('@');
  const els = selector.trim() ? selectAll(root, selector.trim()) : [root];
  if (what === 'text[]') return els.map((e) => clean(textContent(e))).filter(Boolean).join('; ');
  const el = els[0];
  if (!el) return '';
  if (what === 'text') return clean(textContent(el));
  const value = clean(el.attribs?.[what.toLowerCase()]);
  if (baseUrl && ['href', 'src'].includes(what.toLowerCase()) && value) { try { return new URL(value, baseUrl).href; } catch { return ''; } }
  return value;
}

const parseHtml = (text) => parseDocument(String(text), { decodeEntities: true });

/** The readable text of a page: scripts, styles and navigation chrome left out. */
function pageText(html) {
  const doc = parseHtml(html);
  for (const el of descendants(doc)) if (['script', 'style', 'noscript', 'template', 'svg'].includes(el.name)) el.children = [];
  return String(textContent(doc) || '').replace(/\s+/g, ' ').trim(); // whole, for quote checks
}

module.exports = { parseHtml, selectAll, pick, pageText, parseSelector };
