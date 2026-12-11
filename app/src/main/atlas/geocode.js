'use strict';
/*
 * Offline geocoding (plan 02 §5.3, `atlasGeocode`): place names to coordinates from the bundled Natural Earth names —
 * about 240 countries (names, long names, ISO codes, common aliases) and 1,250 cities. Every answer says how precise
 * it is (`country` or `city`); nothing is guessed below that. Exact addresses need an online geocoder (stage 4).
 */
const fs = require('node:fs');
const path = require('node:path');

const ASSETS = path.join(__dirname, '..', '..', '..', 'assets', 'basemap');
const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\bthe\b/g, ' ').replace(/\s+/g, ' ').trim();

// Names datasets use that Natural Earth spells otherwise, to ISO 3166 alpha-3 codes. Keys are folded.
const ALIASES = {
  usa: 'USA', us: 'USA', 'united states': 'USA', america: 'USA', uk: 'GBR', britain: 'GBR', 'great britain': 'GBR', england: 'GBR', scotland: 'GBR', wales: 'GBR',
  russia: 'RUS', 'russian federation': 'RUS', 'south korea': 'KOR', 'korea republic': 'KOR', 'north korea': 'PRK', dprk: 'PRK',
  drc: 'COD', 'dr congo': 'COD', 'dem rep congo': 'COD', 'democratic republic congo': 'COD', 'congo kinshasa': 'COD',
  'republic congo': 'COG', 'congo brazzaville': 'COG', 'congo republic': 'COG', 'ivory coast': 'CIV', 'cote d ivoire': 'CIV',
  czech: 'CZE', 'czech republic': 'CZE', burma: 'MMR', swaziland: 'SWZ', uae: 'ARE', 'viet nam': 'VNM', laos: 'LAO', 'lao pdr': 'LAO',
  turkiye: 'TUR', 'bolivia plurinational state': 'BOL', 'venezuela bolivarian republic': 'VEN', 'tanzania united republic': 'TZA',
};

let index = null;
function load() {
  if (index) return index;
  const countries = JSON.parse(fs.readFileSync(path.join(ASSETS, 'countries.geojson'), 'utf8')).features;
  const places = JSON.parse(fs.readFileSync(path.join(ASSETS, 'places.geojson'), 'utf8')).features;
  const byName = new Map(), byCode = new Map(), byAdm = new Map();
  for (const f of countries) {
    const p = f.properties;
    const entry = { name: p.name, iso3: p.iso3 || p.adm3, at: [p.lx, p.ly].every(Number.isFinite) ? [p.lx, p.ly] : null };
    if (!entry.at) continue;
    for (const n of [p.name, p.long]) if (n) byName.set(fold(n), entry);
    for (const c of [p.iso3, p.iso2, p.adm3]) if (c && c !== '-99') byCode.set(String(c).toUpperCase(), entry);
    if (p.adm3) byAdm.set(p.adm3, entry);
  }
  for (const [alias, code] of Object.entries(ALIASES)) { const hit = byCode.get(code); if (hit && !byName.has(alias)) byName.set(alias, hit); }
  const cities = new Map();
  for (const f of places) {
    const key = fold(f.properties.name);
    if (!cities.has(key)) cities.set(key, []);
    cities.get(key).push({ name: f.properties.name, adm3: f.properties.adm3, at: f.geometry.coordinates, pop: f.properties.pop || 0 });
  }
  index = { byName, byCode, byAdm, cities };
  return index;
}

/** A country by name or ISO code: { name, iso3, at: [lon, lat] } or null. */
function country(value) {
  const { byName, byCode } = load();
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^[A-Za-z]{2,3}$/.test(raw) && byCode.has(raw.toUpperCase())) return byCode.get(raw.toUpperCase());
  const key = fold(raw);
  return byName.get(key) || null;
}

/**
 * The best place for { place?, country? }: a city if one matches (within the country when given), else the
 * country's label point. → { at, precision: 'city' | 'country', name } or null.
 */
function locate({ place, country: countryName }) {
  const { cities } = load();
  const c = countryName ? country(countryName) : null;
  if (place) {
    const found = cities.get(fold(place)) || [];
    const pick = (c ? found.filter((x) => x.adm3 === c.iso3) : found).sort((a, b) => b.pop - a.pop)[0];
    if (pick) return { at: pick.at, precision: 'city', name: pick.name };
    if (!countryName) { const asCountry = country(place); if (asCountry) return { at: asCountry.at, precision: 'country', name: asCountry.name }; }
  }
  if (c) return { at: c.at, precision: 'country', name: c.name };
  return null;
}

module.exports = { locate, country, fold };
