'use strict';
/*
 * "Import feeds…" (plan 01 §5.9, N-a): the sources listed in an OPML file, the format every feed reader exports.
 * Read with htmlparser2 in XML mode. Only http(s) feed addresses are kept; imported sources start with images off.
 */
const { parseDocument } = require('htmlparser2');

const MAX = 500;
/** A normalised http(s) address, or null. */
const web = (text) => { try { const u = new URL(String(text || '').trim()); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } };

/** OPML text → `[{ title, url, feed, images: false }]`, deduplicated by feed address. */
function opmlSources(text) {
  const doc = parseDocument(String(text), { xmlMode: true });
  const out = new Map();
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (out.size >= MAX) return;
      if (node.name === 'outline' && node.attribs?.xmlUrl) {
        const feed = web(node.attribs.xmlUrl);
        if (feed && !out.has(feed)) {
          const site = web(node.attribs.htmlUrl) || feed;
          const title = (node.attribs.title || node.attribs.text || new URL(feed).hostname).replace(/[[\]\n]/g, ' ').trim().slice(0, 120);
          out.set(feed, { title, url: site, feed, images: false });
        }
      }
      walk(node.children);
    }
  };
  walk(doc.children);
  return [...out.values()];
}

module.exports = { opmlSources };
