'use strict';
/*
 * "Save as note" (plan 01 §5.7, stage 3 "Save to vault"): a news item becomes an ordinary note in `News/` (or the
 * folder chosen in Settings), holding the article's own text, not just the feed's two-line summary.
 *
 * The page is fetched like a feed (local and private addresses refused, size capped, no cookies). Its main text is
 * found by markup (`<article>`, `<main>`, role=main) or else by where the paragraphs are, and written as Markdown
 * from a small allowlist: headings, paragraphs, lists, quotes, code, emphasis and http(s) links. Pictures are left out,
 * so opening the note never contacts the site. When the page gives too little text, the feed's summary is saved.
 * A link already saved is not saved twice; the existing note is returned.
 */
const { parseDocument } = require('htmlparser2');
const { capture, assertCurrent } = require('../vaultBoundary');
const { fetchPage } = require('./newsFetch');
const { safeHref } = require('./newsSanitize');
const { safeTitle, SETS_DIR } = require('./newsSets');

const FOLDER = SETS_DIR; // beside the feed sets, which the window never lists (hiddenNotes.js)
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'embed', 'form', 'button', 'input', 'select', 'textarea',
  'nav', 'aside', 'footer', 'header', 'figure', 'picture', 'img', 'video', 'audio', 'canvas']);
const MIN_TEXT = 280; // less than this is a cookie wall or a teaser: keep the summary instead
const MAX_TEXT = 200000;

const tagsIn = (node, name, out = []) => { for (const c of node.children || []) { if (c.type === 'tag') { if (c.name === name) out.push(c); tagsIn(c, name, out); } } return out; };
const textLength = (node) => (node.type === 'text' ? node.data.trim().length : (node.children || []).reduce((n, c) => n + (SKIP.has(c.name) ? 0 : textLength(c)), 0));

/** The element that holds the article: marked up as such, or else the one whose own paragraphs carry most text. */
function mainOf(doc) {
  for (const pick of [() => tagsIn(doc, 'article'), () => tagsIn(doc, 'main'), () => tagsIn(doc, 'div').filter((d) => d.attribs?.role === 'main')]) {
    const found = pick().sort((a, b) => textLength(b) - textLength(a))[0];
    if (found && textLength(found) >= MIN_TEXT) return found;
  }
  const scores = new Map();
  for (const p of tagsIn(doc, 'p')) if (p.parent) scores.set(p.parent, (scores.get(p.parent) || 0) + textLength(p));
  return [...scores].sort((a, b) => b[1] - a[1])[0]?.[0] || doc;
}

const squash = (s) => s.replace(/\s+/g, ' ');
const escape = (s) => s.replace(/([\\`*_[\]#<>])/g, '\\$1');

/** An element's inline Markdown: text, emphasis, code and links. */
function inline(node) {
  let out = '';
  for (const c of node.children || []) {
    if (c.type === 'text') { out += escape(squash(c.data)); continue; }
    if (c.type !== 'tag' || SKIP.has(c.name)) continue;
    const inner = inline(c);
    if (c.name === 'br') out += '  \n';
    else if (['strong', 'b'].includes(c.name) && inner.trim()) out += `**${inner.trim()}**`;
    else if (['em', 'i'].includes(c.name) && inner.trim()) out += `*${inner.trim()}*`;
    else if (c.name === 'code') out += `\`${squash(textOf(c)).replace(/`/g, '')}\``;
    else if (c.name === 'a') { const href = safeHref(c.attribs?.href); out += href && inner.trim() ? `[${inner.trim()}](${href})` : inner; }
    else out += inner;
  }
  return out;
}
const textOf = (node) => (node.type === 'text' ? node.data : (node.children || []).map(textOf).join(''));

/** An element's block Markdown, one block per paragraph, heading, list item, quote or code block. */
function blocks(node, out = [], depth = 0) {
  for (const c of node.children || []) {
    if (c.type === 'text') { const t = squash(c.data).trim(); if (t) out.push(escape(t)); continue; }
    if (c.type !== 'tag' || SKIP.has(c.name)) continue;
    const h = /^h([1-6])$/.exec(c.name);
    if (h) { const t = inline(c).trim(); if (t) out.push(`${'#'.repeat(Math.max(2, Number(h[1])))} ${t}`); }
    else if (c.name === 'p') { const t = inline(c).trim(); if (t) out.push(t); }
    else if (c.name === 'pre') out.push(`\`\`\`\n${textOf(c).replace(/```/g, "'''").trimEnd()}\n\`\`\``);
    else if (c.name === 'blockquote') { const inner = blocks(c, [], depth); if (inner.length) out.push(inner.join('\n\n').replace(/^/gm, '> ')); }
    else if (c.name === 'ul' || c.name === 'ol') {
      const items = (c.children || []).filter((li) => li.name === 'li').map((li, i) => `${'  '.repeat(depth)}${c.name === 'ol' ? `${i + 1}.` : '-'} ${inline(li).trim()}`).filter((l) => !/^\s*(-|\d+\.)\s*$/.test(l));
      if (items.length) out.push(items.join('\n'));
    } else blocks(c, out, depth);
  }
  return out;
}

/** Page HTML → the article's Markdown body ('' when there is nothing worth keeping). */
function articleMarkdown(html) {
  let doc;
  try { doc = parseDocument(String(html)); } catch { return ''; }
  const body = blocks(mainOf(doc)).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return body.length >= MIN_TEXT ? body.slice(0, MAX_TEXT) : '';
}

const yaml = (s) => JSON.stringify(String(s ?? ''));
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');

/** The note's text: frontmatter that says where it came from, the headline, the body, and the way back. */
function articleNote({ title, link, source, published, body }) {
  return ['---', 'integra: saved-news', `title: ${yaml(title)}`, `source: ${yaml(source)}`, `link: ${link}`,
    ...(published ? [`published: ${day(published)}`] : []), `saved: ${day(Date.now())}`, '---', '',
    `# ${escape(title)}`, '', body, '', `[Read the original](${link})`, ''].join('\n');
}

/**
 * Save `item` ({ title, link, sourceTitle, published, summaryText }) into the vault.
 * → { path, full: true when the page's own text was saved, existed: true when it was saved before }.
 */
async function saveArticle({ vault, index, item, folder = FOLDER, allowLocal = false }) {
  if (!vault.isOpen) throw new Error('Open a vault first');
  const link = safeHref(item?.link);
  if (!link) throw new Error('This item has no web address to save');
  const before = await index.filesWith('link', link).catch(() => []);
  if (before.length) return { path: before[0], full: true, existed: true };
  const owner = capture(vault);
  let body = '';
  try { const page = await fetchPage(link, { allowLocal }); if (page.status === 200 && /html/i.test(page.contentType)) body = articleMarkdown(page.body.toString('utf8')); } catch { /* unreachable page: the summary below */ }
  const full = Boolean(body);
  if (!full) body = escape(String(item.summaryText || '')).trim() || '*The page could not be read; only its link is saved.*';
  const title = String(item.title || '').trim().slice(0, 200) || new URL(link).hostname;
  const base = `${folder || FOLDER}/${safeTitle(title)}`;
  let rel = `${base}.md`;
  for (let n = 2; await vault.exists(rel); n += 1) { if (n > 999) throw new Error('Too many saved notes with that name'); rel = `${base} ${n}.md`; }
  await vault.create(rel, articleNote({ title, link, source: item.sourceTitle || '', published: item.published, body }), { guard: () => assertCurrent(vault, owner) });
  return { path: rel, full, existed: false };
}

module.exports = { saveArticle, articleMarkdown, articleNote, FOLDER };
