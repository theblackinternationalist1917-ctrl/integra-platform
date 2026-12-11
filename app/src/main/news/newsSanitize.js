'use strict';
/*
 * A feed summary is hostile HTML: script, styles, tracking pixels, autoloaded images. This turns it into
 * a small, fixed subset — block and inline emphasis, links, lists, blockquotes — as a *node tree* the
 * renderer builds with `textContent` and `createElement`, never as an HTML string. Images are dropped
 * entirely (thumbnails arrive separately, stage 2), and every link is rebuilt from its http(s) href with
 * the tracking parameters a marketer can follow stripped off.
 */
const { parseDocument } = require('htmlparser2');

const BLOCK = new Set(['p', 'ul', 'ol', 'li', 'blockquote']);
const ALLOW = new Set(['p', 'ul', 'ol', 'li', 'blockquote', 'strong', 'b', 'em', 'i', 'br', 'a']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'svg', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'video', 'audio', 'canvas', 'template']);
// Parameters used to identify a campaign, not the content; dropping them is the difference between a link
// and a tracker.
const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_[a-z]+|igshid|ref(?:_\w+)?|source|spm|scm|cmpid|_ga|_gl|gbraid|wbraid|soc_src|soc_trk)$/i;

const TEXT_LIMIT = 20000; // a cap on the whole summary, so one hostile item cannot balloon the store

/** A link only where it points somewhere and uses the two schemes a page may open. */
function safeHref(raw) {
  if (typeof raw !== 'string') return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url.href;
}

function walk(node, out) {
  for (const child of node.children || []) {
    if (child.type === 'text') { out.push(child.data || ''); continue; }
    if (child.type !== 'tag' && child.type !== 'script' && child.type !== 'style') continue;
    const name = String(child.name || '').toLowerCase();
    if (SKIP.has(name)) continue;
    if (!ALLOW.has(name)) { walk(child, out); continue; } // unknown: keep its text, drop the wrapper
    const kids = [];
    walk(child, kids);
    if (name === 'br') { out.push({ t: 'br', c: [] }); continue; }
    if (name === 'a') {
      const href = safeHref(child.attribs?.href);
      if (!href) { out.push(...kids); continue; } // a dead link is just its text
      out.push({ t: 'a', a: { href }, c: kids });
      continue;
    }
    out.push({ t: name, c: kids });
  }
}

/** Collapse the tree to plain prose: block boundaries become breaks, everything else its text. */
function textOf(nodes) {
  let out = '';
  const visit = (list) => {
    for (const n of list) {
      if (typeof n === 'string') { out += n; continue; }
      if (n.t === 'br') { out += '\n'; continue; }
      if (n.t === 'a') { visit(n.c); out += n.a.href ? ` (${n.a.href})` : ''; continue; }
      if (BLOCK.has(n.t)) {
        visit(n.c);
        if (n.t === 'p' || n.t === 'blockquote') out += '\n\n';
        else if (n.t === 'li') out += '\n';
        continue;
      }
      visit(n.c);
    }
  };
  visit(nodes);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, TEXT_LIMIT);
}

/** `html` → an array of safe nodes (strings and `{t, a?, c}`). Empty on nonsense or an oversized body. */
function sanitize(html) {
  if (typeof html !== 'string' || !html) return [];
  let doc;
  try { doc = parseDocument(html); } catch { return []; }
  const out = [];
  walk(doc, out);
  // Guard against a pathological summary growing past the cap after sanitising.
  const keep = [];
  let size = 0;
  for (const n of out) {
    const t = typeof n === 'string' ? n : textOf([n]);
    size += t.length;
    if (size > TEXT_LIMIT) break;
    keep.push(n);
  }
  return keep;
}

/** `html` → plain text, for a two-line card and (later) the assistant. */
function toText(html) {
  return textOf(sanitize(html));
}

module.exports = { sanitize, toText, textOf, safeHref };
