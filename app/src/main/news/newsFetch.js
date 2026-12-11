'use strict';
/*
 * The network half of the news pipeline (plan 01 §5.4). `safeFetch` (net/safeFetch.js) already refuses
 * local and private addresses after DNS, checks the CA blocklist, caps the response and bounds redirects;
 * this adds what feeds specifically need — the feed Accept header, a plain reader User-Agent, and
 * conditional GET so a check that finds nothing new costs almost nothing.
 *
 * `allowLocal` is the test-only switch: the bench runs a fixture server on loopback, which the shipped
 * app must never reach. Nothing in the app sets it.
 */
const { safeFetch } = require('../net/safeFetch');

const UA = `Integra/${require('../../../package.json').version} (+feed reader)`;
const ACCEPT = 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json, text/html;q=0.9, */*;q=0.1';

/** A page fetch for discovery: like a feed fetch, but asking for HTML. */
const PAGE_ACCEPT = 'text/html, application/xhtml+xml, application/xml;q=0.9, */*;q=0.1';

/**
 * GET `url` as a feed. Returns `{ url, status, contentType, body, etag, lastModified }`, or
 * `{ notModified: true, url }` on a 304. `etag`/`lastModified` from the previous check make it conditional.
 */
async function fetchFeed(url, { etag, lastModified, allowLocal = false, maxBytes = 5 * 1024 * 1024, timeout, accept = ACCEPT } = {}) {
  const headers = { 'User-Agent': UA };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  const res = await safeFetch(url, { accept, headers, allowLocal, maxBytes, timeout });
  if (res.status === 304) return { notModified: true, url: res.url };
  return {
    url: res.url,
    status: res.status,
    contentType: res.contentType,
    body: res.body,
    etag: res.headers?.etag,
    lastModified: res.headers?.['last-modified'],
  };
}

/** GET `url` as an HTML page, with the same conditional checks as native feeds. */
function fetchPage(url, options = {}) {
  return fetchFeed(url, { maxBytes: 2 * 1024 * 1024, ...options, accept: PAGE_ACCEPT });
}

module.exports = { fetchFeed, fetchPage, UA, ACCEPT };
