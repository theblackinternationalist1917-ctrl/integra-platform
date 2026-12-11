'use strict';
/*
 * Import recipes (plan 02 §5.5): declarative JSON that Integra's own code executes, so every value on the map comes
 * from the source and never from a model's memory. The assistant writes recipes; people can too.
 *
 *   { version: 1, source: { title, url, licence, redistributable },
 *     fetch: { type: 'download' | 'api' | 'html-list', url, format, sheet?, jsonPath?, next?, list?, detail?, limits? },
 *     map: { id?, title?, lat?, lon?, country?, place?, when?, properties: { label: column }, entities?: { kind: [column] } },
 *     geometry: 'point' | 'country' | 'flow', flow?: { from, to, value }, style?: { colorBy?, sizeBy? } }
 *
 * `run` fetches politely (html-list: one request a second at most, robots.txt honoured, page cap) and returns the
 * features with what could not be placed and why. A dry run is the same run without writing anything.
 */
const fs = require('node:fs');
const path = require('node:path');
const { safeFetch, robotsAllow } = require('../net/safeFetch');
const { parseHtml, selectAll, pick } = require('../net/htmlSelect');
const tabular = require('./tabular');
const geo = require('./geo');
const { toFeatures } = require('./importer');
const { country } = require('./geocode');

const FORMATS = new Set(['csv', 'tsv', 'xlsx', 'json', 'geojson', 'kml', 'gpx']);
const GEOMETRY = new Set(['point', 'country', 'flow']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(recipe) {
  const faults = [];
  if (!recipe || recipe.version !== 1) faults.push('version must be 1');
  if (!recipe?.source?.url && recipe?.fetch?.type !== 'local') faults.push('source.url is required');
  const f = recipe?.fetch || {};
  if (!['download', 'api', 'html-list'].includes(f.type)) faults.push('fetch.type must be download, api or html-list');
  if (f.type !== 'html-list' && !FORMATS.has(f.format)) faults.push(`fetch.format must be one of ${[...FORMATS].join(', ')}`);
  if (f.type === 'html-list' && !f.list?.item) faults.push('fetch.list.item (a selector) is required for html-list');
  try { new URL(f.url); } catch { faults.push('fetch.url must be a web address'); }
  if (recipe?.geometry && !GEOMETRY.has(recipe.geometry)) faults.push('geometry must be point, country or flow');
  if (recipe?.geometry === 'flow' && !(recipe.flow?.from && recipe.flow?.to)) faults.push('flow.from and flow.to are required');
  if (faults.length) throw Object.assign(new Error(`This recipe cannot run: ${faults.join('; ')}`), { faults });
  return recipe;
}

/** `$.a.b[*]` paths over JSON: a small, safe subset (keys, [n], [*]). */
function jsonPath(data, expr = '$') {
  let current = [data];
  for (const part of String(expr).replace(/^\$\.?/, '').split(/\.|(?=\[)/).filter(Boolean)) {
    const next = [];
    for (const v of current) {
      if (part === '[*]') { if (Array.isArray(v)) next.push(...v); else if (v && typeof v === 'object') next.push(...Object.values(v)); }
      else if (/^\[\d+\]$/.test(part)) { const x = v?.[Number(part.slice(1, -1))]; if (x !== undefined) next.push(x); }
      else if (v && typeof v === 'object' && part in v) next.push(v[part]);
    }
    current = next;
  }
  return current;
}

const flat = (row) => Object.fromEntries(Object.entries(row && typeof row === 'object' ? row : { value: row }).map(([k, v]) => [k, v != null && typeof v === 'object' ? JSON.stringify(v) : v ?? '']));

/** Rows (objects) from the recipe's source. */
async function rowsOf(recipe, { fetcher, onProgress, signal }) {
  const f = recipe.fetch;
  if (f.type === 'download') {
    const r = await fetcher(f.url, { maxBytes: 100 * 1024 * 1024, timeout: 60000 });
    if (r.status !== 200) throw new Error(`The source answered ${r.status}`);
    if (['geojson', 'kml', 'gpx'].includes(f.format)) return { features: geo.readGeo(`x.${f.format}`, r.body) };
    if (f.format === 'json') return { rows: jsonPath(JSON.parse(r.body.toString('utf8')), f.jsonPath).map(flat) };
    if (f.format === 'xlsx') { const sheets = tabular.readXlsx(r.body); const s = sheets.find((x) => x.name === f.sheet) || sheets[0]; if (!s) throw new Error('The workbook has no sheets'); return tabular.asRecords(s.rows); }
    const text = r.body.toString('utf8');
    return tabular.asRecords(tabular.parseCsv(text, f.format === 'tsv' ? '\t' : tabular.sniff(text)));
  }
  if (f.type === 'api') {
    const rows = []; let url = f.url; const max = Math.min(f.limits?.pages || 50, 200);
    for (let page = 0; url && page < max; page += 1) {
      if (signal?.aborted) throw new Error('Stopped');
      const r = await fetcher(url, { accept: 'application/json' });
      if (r.status !== 200) throw new Error(`The API answered ${r.status} on page ${page + 1}`);
      const data = JSON.parse(r.body.toString('utf8'));
      rows.push(...jsonPath(data, f.jsonPath).map(flat));
      onProgress?.({ pages: page + 1, rows: rows.length });
      const next = f.next ? jsonPath(data, f.next)[0] : null;
      url = typeof next === 'string' && next ? new URL(next, url).href : null;
      if (url) await sleep(500);
    }
    return { rows };
  }
  // html-list: the list page(s), then (optionally) each item's own page for more fields.
  const perSecond = Math.min(Number(f.limits?.perSecond) || 1, 1);
  const maxPages = Math.min(Number(f.limits?.pages) || 200, 500);
  const robots = new Map(); const rows = []; let url = f.url; let requests = 0;
  const get = async (u) => {
    if (signal?.aborted) throw new Error('Stopped');
    if (!(await robotsAllow(u, robots, fetcher))) throw Object.assign(new Error('robots'), { robots: true });
    if (requests++) await sleep(1000 / perSecond);
    const r = await fetcher(u, { accept: 'text/html' });
    if (r.status !== 200) throw new Error(`${new URL(u).pathname} answered ${r.status}`);
    return parseHtml(r.body.toString('utf8'));
  };
  const skipped = [];
  for (let listPage = 0; url && requests < maxPages; listPage += 1) {
    const doc = await get(url);
    for (const item of selectAll(doc, f.list.item)) {
      const row = { link: f.list.link ? pick(item, f.list.link, url) : '' };
      for (const [name, spec] of Object.entries(f.list.fields || {})) row[name] = pick(item, spec, url);
      rows.push(row);
    }
    onProgress?.({ pages: requests, rows: rows.length });
    url = f.list.next ? pick(doc, f.list.next.includes('@') ? f.list.next : `${f.list.next}@href`, url) || null : null;
  }
  if (f.detail?.fields) {
    for (const row of rows) {
      if (!row.link || requests >= maxPages) { if (row.link) skipped.push(row.link); continue; }
      try { const doc = await get(row.link); for (const [name, spec] of Object.entries(f.detail.fields)) row[name] = pick(doc, spec, row.link); }
      catch (e) { skipped.push(`${row.link}${e.robots ? ' (robots.txt)' : ''}`); }
      onProgress?.({ pages: requests, rows: rows.length });
    }
  }
  return { rows, skipped };
}

let countryShapes = null;
const shapeOf = (iso3) => {
  countryShapes ||= new Map(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'basemap', 'countries.geojson'), 'utf8')).features.map((f) => [f.properties.iso3 || f.properties.adm3, f.geometry]));
  return countryShapes.get(iso3) || null;
};

/** Run a recipe → { features, unplaced, counts, skipped, total }. Nothing is written. */
async function run(recipeIn, { fetcher = safeFetch, onProgress, signal } = {}) {
  const recipe = check(recipeIn);
  const got = await rowsOf(recipe, { fetcher, onProgress, signal });
  if (got.features) return { features: got.features.features, unplaced: got.features.faults.map((why, i) => ({ row: i + 1, why })), counts: { exact: got.features.features.length, city: 0, country: 0 }, skipped: [], total: got.features.features.length };
  const records = got.rows || got.records || [];
  const headers = got.headers || [...new Set(records.flatMap((r) => Object.keys(r)))];
  const m = recipe.map || {};
  const props = Object.values(m.properties || {}).filter((c) => headers.includes(c));
  const rename = (f) => {
    const out = {};
    for (const [label, col] of Object.entries(m.properties || {})) if (col in f.properties) out[label] = f.properties[col];
    for (const k of ['title', 'when', 'precision']) if (f.properties[k] !== undefined) out[k] = f.properties[k];
    for (const [kind, cols] of Object.entries(m.entities || {})) out[`entities:${kind}`] = (Array.isArray(cols) ? cols : [cols]).flatMap((c) => String(records[f._row]?.[c] ?? '').split(/[;|]/)).map((s) => s.trim()).filter(Boolean);
    return { type: 'Feature', id: f.id, geometry: f.geometry, properties: out };
  };
  if (recipe.geometry === 'flow') {
    const features = [], unplaced = [];
    records.forEach((r, i) => {
      const a = country(r[recipe.flow.from]), b = country(r[recipe.flow.to]);
      if (!a || !b) { unplaced.push({ row: i + 2, why: `${!a ? r[recipe.flow.from] : r[recipe.flow.to]} is not a known country` }); return; }
      const value = Number(String(r[recipe.flow.value] ?? '').replace(/,/g, ''));
      features.push({ type: 'Feature', id: `${a.iso3}-${b.iso3}-${i}`, geometry: { type: 'LineString', coordinates: [a.at, b.at] }, properties: { kind: 'flow', title: `${a.name} → ${b.name}`, from: a.iso3, to: b.iso3, value: Number.isFinite(value) ? value : null, ...Object.fromEntries(Object.entries(m.properties || {}).map(([l, c]) => [l, r[c]])) } });
    });
    return { features, unplaced, counts: { exact: features.length, city: 0, country: 0 }, skipped: got.skipped || [], total: records.length };
  }
  if (recipe.geometry === 'country') {
    const features = [], unplaced = [], by = new Map();
    records.forEach((r, i) => {
      const c = country(r[m.country]); const shape = c && shapeOf(c.iso3);
      if (!shape) { unplaced.push({ row: i + 2, why: `${r[m.country] || '(blank)'} is not a known country` }); return; }
      const entry = by.get(c.iso3) || { type: 'Feature', id: c.iso3, geometry: shape, properties: { kind: 'region', title: c.name, rows: 0 } };
      entry.properties.rows += 1;
      for (const [label, col] of Object.entries(m.properties || {})) entry.properties[label] = r[col];
      by.set(c.iso3, entry);
    });
    features.push(...by.values());
    return { features, unplaced, counts: { exact: 0, city: 0, country: features.length }, skipped: got.skipped || [], total: records.length };
  }
  const mapping = { id: m.id, title: m.title, lat: m.lat, lon: m.lon, country: m.country, place: m.place, when: m.when, properties: props };
  const out = toFeatures(records, mapping, headers);
  const features = out.features.map((f, k) => rename({ ...f, _row: out.rows[k] }));
  return { features, unplaced: out.unplaced, counts: out.counts, skipped: got.skipped || [], total: records.length };
}

module.exports = { run, check, jsonPath };
