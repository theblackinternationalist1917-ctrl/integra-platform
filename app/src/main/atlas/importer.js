'use strict';
/*
 * Table rows to features with a column mapping (plan 02 §5.5 `map`, used by file imports and recipes alike):
 *
 *   { id?, title?, lat?, lon?, country?, place?, when?, properties: [column…] }
 *
 * Coordinates come from the row's own lat/lon columns when present, else from the offline gazetteer (precision
 * recorded on the feature). A row with no usable location is listed in `unplaced` with its reason; it is never
 * dropped silently, and nothing is ever placed from a guess.
 */
const crypto = require('node:crypto');
const { locate } = require('./geocode');

const NUM = (v) => { const n = Number(String(v ?? '').trim().replace(/,(?=\d{3}\b)/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };

/** A mapping guessed from the headers: the person confirms or changes it before anything is written. */
function suggest(headers) {
  const find = (...res) => headers.find((h) => res.some((re) => re.test(h))) || null;
  return {
    id: find(/^id$/i, /\bid\b/i, /code/i),
    title: find(/^(name|title)$/i, /\bname\b/i, /project/i, /title/i),
    lat: find(/^lat(itude)?$/i, /\blat\b/i, /latitude/i),
    lon: find(/^(lon|lng|long|longitude)$/i, /\b(lon|lng)\b/i, /longitude/i),
    country: find(/^country$/i, /country/i, /nation/i, /^iso3?$/i),
    place: find(/^(city|place|location|town|site)$/i, /city|location|place/i),
    when: find(/^(year|date)$/i, /year|date|start/i),
    properties: headers.filter((h) => !/^(lat(itude)?|lon|lng|long|longitude)$/i.test(h)).slice(0, 40),
  };
}

const checkMapping = (m, headers) => {
  const has = (c) => !c || headers.includes(c);
  for (const key of ['id', 'title', 'lat', 'lon', 'country', 'place', 'when']) if (!has(m[key])) throw new Error(`The column for ${key} is not in the table`);
  if (!(m.lat && m.lon) && !m.country && !m.place) throw new Error('Choose latitude and longitude, or a country or place column');
  return { ...m, properties: (Array.isArray(m.properties) ? m.properties : []).filter((c) => headers.includes(c)).slice(0, 80) };
};

/** → { features, unplaced: [{ row, why }], counts: { exact, city, country }, rows } */
function toFeatures(records, mapping, headers) {
  const m = checkMapping(mapping, headers);
  const features = [], unplaced = [], rows = [], counts = { exact: 0, city: 0, country: 0 };
  const ids = new Set();
  records.forEach((r, i) => {
    let at = null, precision = 'exact';
    const lat = m.lat ? NUM(r[m.lat]) : null, lon = m.lon ? NUM(r[m.lon]) : null;
    if (lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) at = [lon, lat];
    else {
      const found = locate({ place: m.place ? r[m.place] : '', country: m.country ? r[m.country] : '' });
      if (found) { at = found.at; precision = found.precision; }
    }
    if (!at) { unplaced.push({ row: i + 2, why: m.lat ? 'no usable coordinates or place' : 'place not found', title: m.title ? String(r[m.title]).slice(0, 80) : '' }); return; }
    counts[precision] += 1;
    let id = m.id && String(r[m.id]).trim() ? String(r[m.id]).trim().replace(/[^0-9A-Za-z:_.-]/g, '-').replace(/^[^0-9A-Za-z]+/, '').slice(0, 100) : '';
    if (!id) id = crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16);
    if (ids.has(id)) id = `${id}-${i}`;
    ids.add(id);
    const properties = Object.fromEntries(m.properties.map((c) => [c, r[c]]));
    if (m.title) properties.title = String(r[m.title] ?? '').slice(0, 300);
    if (m.when) properties.when = String(r[m.when] ?? '').slice(0, 40);
    if (precision !== 'exact') properties.precision = precision;
    rows.push(i);
    features.push({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [Number(at[0].toFixed(6)), Number(at[1].toFixed(6))] }, properties });
  });
  return { features, unplaced, counts, rows }; // rows[k]: the source row of features[k]
}

module.exports = { suggest, toFeatures, checkMapping };
