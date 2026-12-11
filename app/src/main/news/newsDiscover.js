'use strict';
/*
 * Address → sources (plan 01 §5.6): pasting any web address finds its feed, or the view offers Watch / Pin.
 * The steps run in order and stop at the first that yields a source:
 *   1. the address is itself a feed;
 *   2. the page declares feeds (`<link rel="alternate">`);
 *   3. known address shapes (YouTube, Reddit, Mastodon, Bluesky, Substack, WordPress, Medium, GitHub);
 *   4. common feed paths on the same site.
 * At most one page plus (worst case) six path guesses are fetched, and every result is checked to be a feed
 * before it is offered. `allowLocal` is the bench's loopback switch; the app never sets it.
 */
const { parseDocument } = require('htmlparser2');
const { fetchFeed, fetchPage } = require('./newsFetch');
const { parseFeed } = require('./newsParse');
const { previewPage } = require('./newsPage');

const FEED_TYPE = /(?:rss|atom|feed\+json|application\/(?:rss|atom)|text\/xml)/i;
const COMMON = ['feed', 'rss', 'rss.xml', 'atom.xml', 'feed.xml', 'index.xml'];

function looksLikeFeed(res) {
  if (FEED_TYPE.test(res.contentType)) return true;
  try { parseFeed(res.body, res.contentType); return true; } catch { return false; }
}

/** Every `<link rel=alternate>` feed address a page declares, in order. */
function declaredFeeds(html, base) {
  const doc = parseDocument(html);
  const out = [];
  const visit = (node) => {
    for (const c of node.children || []) {
      if (c.type === 'tag') {
        if (c.name === 'link') {
          const rel = String(c.attribs?.rel || '').toLowerCase();
          const type = String(c.attribs?.type || '');
          const href = c.attribs?.href;
          if (/\balternate\b/.test(rel) && FEED_TYPE.test(type) && href) {
            try {
              const url = new URL(href, base);
              if (['https:', 'http:'].includes(url.protocol)) out.push(url.href);
            } catch { /* ignore an invalid declaration */ }
          }
        }
        visit(c);
      }
    }
  };
  visit(doc);
  return out;
}

/** Known address shapes → candidate feed addresses (plan 01 §5.6 step 3). */
function knownPatterns(raw) {
  let url;
  try { url = new URL(raw); } catch { return []; }
  const host = url.hostname.toLowerCase();
  if (host === 'www.youtube.com' || host === 'youtube.com') {
    const id = url.pathname.startsWith('/channel/') ? url.pathname.split('/')[2] : url.searchParams.get('list');
    return id ? [`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`] : [];
  }
  if (host === 'reddit.com' || host.endsWith('.reddit.com')) return [`${url.origin}${url.pathname}.rss`];
  if (host === 'mastodon.social' || host.endsWith('.social') || host.endsWith('.online')) return [`${url.origin}${url.pathname}.rss`];
  if (host === 'bsky.app' || host === 'www.bsky.app') return [`${url.origin}${url.pathname}/rss`];
  if (host.endsWith('substack.com')) return [`${url.origin}${url.pathname.replace(/\/$/, '')}/feed`];
  if (host.endsWith('medium.com')) return [`${url.origin}${url.pathname.replace(/\/$/, '')}/feed`];
  if (host.endsWith('wordpress.com') || host.endsWith('wordpress.org')) return [`${url.origin}/feed`];
  if (host === 'github.com' || host === 'www.github.com') {
    const [ , user, repo ] = url.pathname.split('/');
    return user && repo ? [`${url.origin}/${user}/${repo}/releases.atom`, `${url.origin}/${user}/${repo}/commits.atom`] : [];
  }
  return [];
}

async function firstFeed(candidates, allowLocal) {
  for (const feed of candidates) {
    try {
      const res = await fetchFeed(feed, { allowLocal, timeout: 4500 });
      if (res.notModified || res.status !== 200) continue;
      if (!looksLikeFeed(res)) continue;
      const parsed = parseFeed(res.body, res.contentType);
      return { feed: res.url, title: parsed.title || '', sample: parsed.items.slice(0, 3).map((i) => i.title).filter(Boolean) };
    } catch { /* next candidate */ }
  }
  return null;
}

/** One address → its discovery result. */
async function discoverOne(raw, { allowLocal = false, choose } = {}) {
  const text = String(raw ?? '').trim();
  const url = /^[\w-]+(?:\.[\w-]+)+(?:[/:?#]|$)/i.test(text) ? `https://${text}` : text;
  let parsed;
  try { parsed = new URL(url); } catch { return { url, found: 'none', reason: 'not a web address' }; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return { url, found: 'none', reason: 'not a web address' };

  // 1. the address is a feed.
  let page;
  try {
    const res = await fetchFeed(url, { allowLocal });
    if (res.status === 200 && looksLikeFeed(res)) {
      const p = parseFeed(res.body, res.contentType);
      return { url, found: 'feed', feed: res.url, title: p.title || '', sample: p.items.slice(0, 3).map((i) => i.title).filter(Boolean) };
    }
    if (res.status === 200 && /html/i.test(res.contentType)) page = res;
  } catch { /* not a feed; keep looking */ }

  // 2. the page declares feeds.
  try {
    page ||= await fetchPage(url, { allowLocal });
    const declared = declaredFeeds(page.body.toString('utf8'), page.url).slice(0, 8);
    if (declared.length) {
      const hit = await firstFeed(declared, allowLocal);
      if (hit) return { url, found: 'feed', ...hit };
    }
  } catch { /* page unreadable */ }

  // 3. known address shapes, then 4. common paths.
  const guesses = [...knownPatterns(page?.url || url), ...COMMON.map((p) => `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}/${p}`)];
  const hit = await firstFeed([...new Set(guesses)].slice(0, 12), allowLocal);
  if (hit) return { url, found: 'feed', ...hit };

  if (page) {
    const website = await previewPage(page, { choose, allowLocal }).catch(() => null);
    if (website) return { url: page.url, found: 'website', watch: 'page', images: false, ...website };
  }
  return { url, found: 'page', reason: 'Could not find updates to follow on this page' };
}

/** Several addresses at once, one per line, each with its own result. */
async function discover(urls, options = {}) {
  const list = (Array.isArray(urls) ? urls : [urls]).slice(0, 50);
  const results = [];
  for (let cursor = 0; cursor < list.length; cursor += 4) {
    results.push(...await Promise.all(list.slice(cursor, cursor + 4).map(url => discoverOne(url, options))));
  }
  return results;
}

module.exports = { discover, discoverOne, declaredFeeds, knownPatterns, looksLikeFeed };
