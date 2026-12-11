'use strict';
/*
 * Builds the atlas's offline base map (plan 02 §5.2) from Natural Earth (public domain):
 *
 *   node scripts/make-basemap.js <folder holding the Natural Earth GeoJSON downloads>
 *
 * Keeps only what the map draws or the gazetteer needs (names, ISO codes, population rank), rounds coordinates to
 * 0.01° (~1 km, finer than 1:50m drawing), and writes assets/basemap/*.geojson plus SOURCES.json. The outputs are
 * committed, so a build never depends on the network.
 */
const fs = require('node:fs');
const path = require('node:path');

const SRC = process.argv[2];
const OUT = path.join(__dirname, '..', 'assets', 'basemap');
const round = (v) => (Array.isArray(v) ? v.map(round) : Math.round(v * 100) / 100);
const keep = (props, fields) => Object.fromEntries(fields.map(([from, to]) => [to, props[from] ?? null]).filter(([, v]) => v !== null && v !== -99 && v !== '-99'));

const LAYERS = {
  countries: ['ne_50m_admin_0_countries', [['NAME', 'name'], ['NAME_LONG', 'long'], ['ISO_A3', 'iso3'], ['ADM0_A3', 'adm3'], ['ISO_A2', 'iso2'], ['CONTINENT', 'continent'], ['LABEL_X', 'lx'], ['LABEL_Y', 'ly']]],
  lakes: ['ne_50m_lakes', [['name', 'name']]],
  rivers: ['ne_50m_rivers_lake_centerlines', [['name', 'name']]],
  places: ['ne_50m_populated_places_simple', [['name', 'name'], ['adm0_a3', 'adm3'], ['adm1name', 'region'], ['scalerank', 'rank'], ['pop_max', 'pop']]],
};

// Admin-1 polygons are only used to extract their curated label coordinates; don't ship their large geometries.
function regionLabels(data) {
  return data.features.flatMap(({ properties: p }) => {
    const { longitude: x, latitude: y, min_label: minZoom } = p;
    if (!p.name || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) return [];
    return [{ type: 'Feature', properties: { name: p.name, country: p.adm0_a3, minZoom: Number.isFinite(minZoom) ? minZoom : 7 },
      geometry: { type: 'Point', coordinates: round([x, y]) } }];
  });
}

fs.mkdirSync(OUT, { recursive: true });
const sources = [];
for (const [name, [file, fields]] of Object.entries(LAYERS)) {
  const data = JSON.parse(fs.readFileSync(path.join(SRC, `${file}.geojson`), 'utf8'));
  const features = data.features.map((f) => ({ type: 'Feature', properties: keep(f.properties, fields), geometry: { type: f.geometry.type, coordinates: round(f.geometry.coordinates) } }));
  const text = JSON.stringify({ type: 'FeatureCollection', features });
  fs.writeFileSync(path.join(OUT, `${name}.geojson`), text);
  sources.push({ layer: name, from: `Natural Earth ${file}`, url: `https://www.naturalearthdata.com/`, licence: 'Public domain', features: features.length, bytes: text.length });
}
const regionFile = 'ne_10m_admin_1_states_provinces';
const regions = regionLabels(JSON.parse(fs.readFileSync(path.join(SRC, `${regionFile}.geojson`), 'utf8')));
const regionText = JSON.stringify({ type: 'FeatureCollection', features: regions });
fs.writeFileSync(path.join(OUT, 'regions.geojson'), regionText);
sources.push({ layer: 'regions', from: `Natural Earth ${regionFile} v5.1.2 (label coordinates)`, url: 'https://www.naturalearthdata.com/', licence: 'Public domain', features: regions.length, bytes: regionText.length });
fs.writeFileSync(path.join(OUT, 'SOURCES.json'), `${JSON.stringify({ made: new Date().toISOString().slice(0, 10), sources }, null, 2)}\n`);
console.log(sources.map((s) => `${s.layer} ${s.features} features ${(s.bytes / 1024).toFixed(0)} KB`).join('\n'));
