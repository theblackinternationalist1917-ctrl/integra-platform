'use strict';

const { parseHtml, selectAll, pick } = require('../net/htmlSelect');
const { robotsAllow } = require('../net/safeFetch');
const { fetchPage } = require('./newsFetch');
const { dateMs, sha } = require('./newsParse');

const MAX_ROWS = 150;
const SECTION = new Set(['main', 'body']);
const CHROME = new Set(['nav', 'header', 'footer', 'aside']);
const ROW = new Set(['li', 'article', 'tr']);
const HEADING = /^h[1-6]$/;
const ADDED = /^(added|updated)\b/i;

function webUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

function step(node) {
  const classes = (node.attribs?.class || '').split(/\s+/).filter(value => /^[a-z_][\w-]{0,48}$/i.test(value)
    && !/^(active|selected|first|last|odd|even|post-\d+)$/.test(value)).slice(0, 5);
  return [node.name, ...classes].join('.');
}

function trail(node, stop, max = 9) {
  const parts = [];
  for (let current = node; current?.name && current !== stop && parts.length < max; current = current.parent) {
    parts.unshift(step(current));
    if (SECTION.has(current.name)) break;
  }
  return parts.join(' > ');
}

function patternOf(text) {
  if (typeof text !== 'string' || text.length > 1800) throw new Error('The website source needs a fresh preview');
  const pattern = JSON.parse(text);
  for (const key of ['row', 'link', 'title', 'date']) {
    const value = pattern?.[key];
    if (typeof value !== 'string' || value.length > 800 || !/^[\w. >-]*$/.test(value) || (key === 'row' && !value)) {
      throw new Error('The website source needs a fresh preview');
    }
  }
  return pattern;
}

function itemsFor(doc, address, pattern) {
  const seen = new Set();
  const source = new URL(address);
  const items = [];
  for (const row of selectAll(doc, pattern.row).slice(0, MAX_ROWS)) {
    const title = pick(row, pattern.title).slice(0, 300);
    const link = webUrl(pick(row, `${pattern.link}@href`), address);
    if (!title || !link || link.href === source.href || seen.has(link.href)) continue;
    seen.add(link.href);
    const rawDate = pattern.date ? pick(row, `${pattern.date}@datetime`) || pick(row, pattern.date) : '';
    const published = dateMs(/^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? `${rawDate}T12:00:00Z` : rawDate);
    items.push({ id: sha(link.href), title, link: link.href, published, summaryHtml: '' });
  }
  return items;
}

function findCandidates(doc, address) {
  const anchors = selectAll(doc, 'main a[href]');
  const groups = new Map();
  for (const anchor of (anchors.length ? anchors : selectAll(doc, 'body a[href]')).slice(0, 1200)) {
    const parents = [];
    for (let n = anchor.parent; n?.name && !SECTION.has(n.name); n = n.parent) parents.push(n);
    if (parents.some(n => CHROME.has(n.name))) continue;
    const headline = parents.find(n => HEADING.test(n.name));
    const inside = headline ? null : selectAll(anchor, 'h1,h2,h3,h4,h5,h6')[0];
    const row = parents.find(n => ROW.has(n.name)) || headline?.parent || (inside ? anchor : null);
    if (!row || !pick(anchor, '').trim() || !webUrl(anchor.attribs.href, address)) continue;
    const rowSelector = trail(row, null);
    const link = trail(anchor, row);
    const title = inside ? trail(inside, row) : link;
    const key = `${rowSelector}\n${link}`;
    const group = groups.get(key) || { rows: new Set(), row: rowSelector, link, title };
    group.rows.add(row);
    groups.set(key, group);
  }

  const candidates = [];
  for (const group of [...groups.values()].filter(group => group.rows.size >= 2).sort((a, b) => b.rows.size - a.rows.size).slice(0, 24)) {
    const first = group.rows.values().next().value;
    const dates = selectAll(first, 'time');
    const added = dates.find(n => n.parent !== first && ADDED.test(pick(n.parent, '')));
    const date = added || dates[0];
    const pattern = { row: group.row, link: group.link, title: group.title, date: date ? trail(date, first) : '' };
    const items = itemsFor(doc, address, pattern);
    if (items.length < 2) continue;
    const current = items.filter(item => item.published).length;
    const score = Math.min(items.length, 25) + Math.min(current, 6) * 3 + (added ? 18 : 0)
      + (/latest|news|posts|articles|updates/i.test(group.row) ? 8 : 0)
      - (/related|menu|periodical|sidebar|category/i.test(group.row) ? 8 : 0);
    candidates.push({ pattern, items, score });
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 5);
}

async function previewPage(page, { choose, allowLocal } = {}) {
  if (page.status !== 200 || !/html/i.test(page.contentType)) return null;
  const doc = parseHtml(page.body.toString('utf8'));
  const candidates = findCandidates(doc, page.url);
  if (!candidates.length) return null;
  if (!await robotsAllow(page.url, new Map(), (url, options) => fetchPage(url, { ...options, allowLocal }))) return null;
  const options = candidates.map(({ pattern, items }, i) => ({ id: `list${i + 1}`, layout: pattern.row, count: items.length,
    dated: items.filter(item => item.published).length, added: /date-added|updated/i.test(pattern.date), titles: items.slice(0, 3).map(item => item.title.slice(0, 100)) }));
  const id = options.length > 1 && choose ? await choose(options).catch(() => null) : null;
  const selected = candidates[options.findIndex(option => option.id === id)] || candidates[0];
  return { title: pick(doc, 'title').slice(0, 100) || new URL(page.url).hostname,
    pattern: JSON.stringify(selected.pattern), sample: selected.items.slice(0, 3).map(item => item.title) };
}

async function readPage(source, opts) {
  if (!await robotsAllow(source.url, new Map(), (url, options) => fetchPage(url, { ...options, allowLocal: opts.allowLocal }))) {
    throw new Error('This website does not allow automatic checks');
  }
  const page = await fetchPage(source.url, opts);
  if (page.notModified) return page;
  if (page.status !== 200 || !/html/i.test(page.contentType)) throw new Error('Could not read updates from this website');
  const items = itemsFor(parseHtml(page.body.toString('utf8')), page.url, patternOf(source.pattern));
  if (!items.length) throw new Error('The website layout changed. Preview the link again to resume updates.');
  return { ...page, parsed: { items } };
}

module.exports = { previewPage, readPage, patternOf };
