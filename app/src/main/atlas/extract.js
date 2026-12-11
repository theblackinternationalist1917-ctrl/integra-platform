'use strict';
/*
 * Checked extraction (plan 02 §5.5): when a source has no clean data (an interactive explorer, a report, a page of
 * prose), the assistant extracts rows, and every row carries `_source: { url, quote }`. Integra fetches the source
 * itself and accepts a row only if the quote is in the source word for word (whitespace and case normalised) and
 * every value of the row appears inside that quote — numbers exactly, names exactly. Locations are never taken from
 * the model: place names are geocoded here. A rejected row is listed with its reason; nothing is ever padded.
 */
const crypto = require('node:crypto');
const { safeFetch } = require('../net/safeFetch');
const { pageText } = require('../net/htmlSelect');
const { locate } = require('./geocode');

const norm = (s) => String(s ?? '').normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const numbersIn = (s) => (norm(s).match(/-?\d[\d,]*(?:\.\d+)?/g) || []).map((n) => n.replace(/,/g, ''));

/** Is `value` stated inside `quote`? Numbers must appear as the same number; text must appear as written. */
function stated(value, quote) {
  const v = norm(value), q = norm(quote);
  if (!v) return true;
  if (/^-?[\d,]+(\.\d+)?$/.test(v.replace(/[%$€£\s]/g, ''))) {
    const want = v.replace(/[%$€£\s,]/g, '');
    return numbersIn(q).includes(want);
  }
  return q.includes(v);
}

async function sourceText(url, cache, fetcher, pdfToText) {
  if (!cache.has(url)) {
    cache.set(url, (async () => {
      const r = await fetcher(url, { maxBytes: 20 * 1024 * 1024, timeout: 45000 });
      if (r.status !== 200) throw new Error(`answered ${r.status}`);
      if (/pdf/i.test(r.contentType) || r.body.subarray(0, 5).toString() === '%PDF-') {
        if (!pdfToText) throw new Error('a PDF, which needs the app window to read');
        return norm(await pdfToText(r.body));
      }
      return norm(/html/i.test(r.contentType) || /^\s*</.test(r.body.subarray(0, 200).toString()) ? pageText(r.body.toString('utf8')) : r.body.toString('utf8'));
    })());
  }
  return cache.get(url);
}

/**
 * rows: [{ ...values, _source: { url, quote } }], with `place`/`country` naming where the row is.
 * → { features, rejected: [{ row, why }] }
 */
async function checkRows(rows, { fetcher = safeFetch, pdfToText = null, placeKey = 'place', countryKey = 'country', titleKey = 'title' } = {}) {
  const cache = new Map(); const features = []; const rejected = [];
  for (const [i, row] of (Array.isArray(rows) ? rows : []).slice(0, 2000).entries()) {
    const src = row?._source;
    const values = Object.entries(row || {}).filter(([k]) => k !== '_source');
    if (!src?.url || !src?.quote) { rejected.push({ row: i + 1, why: 'no source quote' }); continue; }
    let text;
    try { text = await sourceText(src.url, cache, fetcher, pdfToText); } catch (e) { rejected.push({ row: i + 1, why: `source could not be read (${e.message})` }); continue; }
    const quote = norm(src.quote);
    if (quote.length < 12 || !text.includes(quote)) { rejected.push({ row: i + 1, why: 'quote not found in the source' }); continue; }
    const missing = values.filter(([, v]) => !stated(v, quote)).map(([k]) => k);
    if (missing.length) { rejected.push({ row: i + 1, why: `not in the quote: ${missing.slice(0, 4).join(', ')}` }); continue; }
    const where = locate({ place: row[placeKey], country: row[countryKey] });
    if (!where) { rejected.push({ row: i + 1, why: 'place not found' }); continue; }
    const properties = Object.fromEntries(values.map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v).slice(0, 2000)]));
    if (row[titleKey]) properties.title = String(row[titleKey]).slice(0, 300);
    properties.precision = where.precision;
    properties.extracted = true;
    properties.quote = String(src.quote).slice(0, 1000);
    properties.sourceUrl = String(src.url).slice(0, 500);
    features.push({ type: 'Feature', id: crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 16), geometry: { type: 'Point', coordinates: where.at }, properties });
  }
  return { features, rejected };
}

module.exports = { checkRows, stated, norm };
