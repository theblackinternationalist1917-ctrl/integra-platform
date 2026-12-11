'use strict';
/*
 * One feed's bytes → `{ title, items }`, from RSS 0.9x/1.0/2.0, Atom 1.0 and JSON Feed 1.1. Read with
 * htmlparser2 in XML mode (already a dependency), never with a regex. Each item is normalised to one shape
 * so the store and the view know nothing of the source format:
 *
 *   { id, title, link, published, updated, author, summaryHtml, image, enclosure }
 *
 * `id` is the feed's own id (guid / atom id / json id); when a feed omits it, it is the sha256 of the
 * canonical link, so the same article from the same feed is always the same item. `summaryHtml` is the raw
 * summary as the feed gave it — the pipeline sanitises it with newsSanitize.js before it is stored or shown.
 */
const crypto = require('node:crypto');
const { parseDocument } = require('htmlparser2');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A node's text children, flattened (entities decoded by the parser). */
function text(node) {
  if (!node) return '';
  if (node.type === 'text') return node.data || '';
  return String(node.children?.map((c) => text(c)).join('') || '');
}

/** A node's children serialised back to HTML (for Atom `summary`/`content` whose children are real tags). */
function innerHtml(node) {
  if (!node) return '';
  if (node.type === 'text') return node.data || '';
  const parts = [];
  for (const c of node.children || []) {
    if (c.type === 'text') { parts.push(String(c.data ?? '')); continue; }
    if (c.type !== 'tag') continue;
    const attrs = Object.entries(c.attribs || {}).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    parts.push(`<${c.name}${attrs}>`, innerHtml(c), `</${c.name}>`);
  }
  return parts.join('');
}

/** The first child tag named `name`, searched recursively (so a root <rss> is not <rss:title>). */
function find(node, ...names) {
  if (!node?.children) return null;
  for (const c of node.children) {
    if (c.type !== 'tag') continue;
    const local = String(c.name || '').split(':').pop();
    if (names.includes(local) || names.includes(String(c.name || '').toLowerCase())) return c;
  }
  for (const c of node.children) if (c.type === 'tag') {
    const hit = find(c, ...names);
    if (hit) return hit;
  }
  return null;
}

/** Every child tag named `name`, recursive. */
function all(node, name) {
  const out = [];
  const visit = (n) => {
    for (const c of n?.children || []) {
      if (c.type !== 'tag') continue;
      const local = String(c.name || '').split(':').pop();
      if (local === name || String(c.name || '').toLowerCase() === name) out.push(c);
      visit(c);
    }
  };
  visit(node);
  return out;
}

const MAX_ITEMS = 1000;
const MAX_TEXT = 20000;

const cap = (value) => String(value ?? '').slice(0, MAX_TEXT);

function dateMs(value) {
  if (!value) return 0;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return 0;
  // A date more than a day in the future is a feed trying to stay on top; clamp it.
  return Math.min(t, Date.now() + 24 * 3600 * 1000);
}

function linkOf(node) {
  const a = node?.attribs?.href;
  if (!a) return '';
  try {
    const u = new URL(a);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : '';
  } catch { return ''; }
}

function enclosureOf(node) {
  const enc = find(node, 'enclosure');
  if (!enc?.attribs?.url) return null;
  return { url: enc.attribs.url, type: enc.attribs.type || '', length: Number(enc.attribs.length) || 0 };
}

function normalize(raw) {
  const title = cap(raw.title || '');
  const link = raw.link || '';
  return {
    id: raw.id || sha(link || `${title}|${raw.published}`),
    title,
    link,
    published: dateMs(raw.published),
    updated: dateMs(raw.updated || raw.published),
    author: cap(raw.author || ''),
    summaryHtml: cap(raw.summaryHtml || ''),
    image: raw.image || null,
    enclosure: raw.enclosure || null,
  };
}

/** Atom: `entry` nodes already carry most fields. */
function parseAtom(doc) {
  const root = find(doc, 'feed');
  const title = text(find(root, 'title'));
  const image = find(root, 'logo', 'icon')?.attribs?.url || null;
  const items = all(root, 'entry').map((entry) => {
    const linkNode = find(entry, 'link');
    const summaryNode = find(entry, 'summary', 'content');
    return normalize({
      id: text(find(entry, 'id')),
      title: text(find(entry, 'title')),
      link: linkOf(linkNode) || linkNode?.attribs?.href || '',
      published: text(find(entry, 'published', 'updated')),
      updated: text(find(entry, 'updated', 'published')),
      author: text(find(entry, 'author', 'name')),
      summaryHtml: innerHtml(summaryNode),
      image: imageOf(entry, image),
      enclosure: enclosureOf(entry),
    });
  });
  return { title, items: items.slice(0, MAX_ITEMS) };
}

function imageOf(node, topImage) {
  const media = find(node, 'thumbnail') || find(node, 'media:thumbnail') || find(node, 'media:content');
  return media?.attribs?.url || topImage || null;
}

/** RSS 0.9x/1.0/2.0: `channel` then a list of `item`. */
function parseRss(doc) {
  const channel = find(doc, 'channel') || doc;
  const title = text(find(channel, 'title'));
  const image = find(channel, 'image')?.attribs?.url || null;
  const items = all(channel, 'item').map((item) => {
    const guid = find(item, 'guid');
    return normalize({
      id: text(guid),
      title: text(find(item, 'title')),
      link: linkOf(find(item, 'link')) || text(find(item, 'link')) || (guid?.attribs?.isPermaLink !== 'false' ? text(guid) : ''),
      published: text(find(item, 'pubDate', 'date')),
      updated: text(find(item, 'pubDate', 'date')),
      author: text(find(item, 'author', 'creator')),
      summaryHtml: text(find(item, 'description', 'content:encoded', 'content')),
      image: imageOf(item, image),
      enclosure: enclosureOf(item),
    });
  });
  return { title, items: items.slice(0, MAX_ITEMS) };
}

/** JSON Feed 1.1. */
function parseJson(body) {
  const feed = JSON.parse(body);
  const title = cap(feed.title || '');
  const items = (Array.isArray(feed.items) ? feed.items : []).map((item) => ({
    ...normalize({
      id: item.id,
      title: item.title,
      link: item.url || item.external_url || item.id,
      published: item.date_published || item.date_modified,
      updated: item.date_modified || item.date_published,
      author: typeof item.author === 'object' ? item.author?.name : item.author,
      summaryHtml: item.content_html || item.summary || item.content_text || '',
      image: item.image || item.banner_image || '',
      enclosure: null,
    }),
    enclosure: Array.isArray(item.attachments) && item.attachments[0]?.url
      ? { url: item.attachments[0].url, type: item.attachments[0].mime_type || '', length: Number(item.attachments[0].size_in_bytes) || 0 }
      : null,
  }));
  return { title, items: items.slice(0, MAX_ITEMS) };
}

/** Sniff the bytes for XML vs JSON, then parse. Throws with a person-readable reason on nonsense. */
function parseFeed(body, contentType = '') {
  if (typeof body === 'string') body = Buffer.from(body, 'utf8');
  if (!body || !body.length) throw new Error('Empty feed');
  const head = body.subarray(0, 1024).toString('utf8').trim();
  const jsonLike = head.startsWith('{') || head.startsWith('[') || /application\/(?:feed\+)?json|^application\/json/i.test(contentType);
  if (jsonLike) {
    try {
      const parsed = parseJson(body.toString('utf8'));
      if (!parsed.items.length && !parsed.title) throw new Error('not a feed');
      return parsed;
    } catch { throw new Error('That feed is not readable'); }
  }
  let doc;
  try { doc = parseDocument(body.toString('utf8'), { xmlMode: true }); } catch { throw new Error('That feed is not readable'); }
  if (find(doc, 'feed') && all(doc, 'entry').length) return parseAtom(doc);
  if (find(doc, 'channel') || all(doc, 'item').length) return parseRss(doc);
  throw new Error('That feed is not readable');
}

module.exports = { parseFeed, sha, dateMs };
