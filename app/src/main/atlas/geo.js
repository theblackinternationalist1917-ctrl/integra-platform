'use strict';
/*
 * Map files to features (plan 02 §5.7): GeoJSON (a FeatureCollection, a Feature or a bare geometry), KML and GPX.
 * Every feature leaves with a stable id (the file's own when it has one, else a hash of its content and position)
 * and passes format.checkFeature; what does not pass is counted and reported, never silently dropped.
 */
const crypto = require('node:crypto');
const { Parser } = require('htmlparser2');
const { checkFeature } = require('./format');

const MAX_FEATURES = 100000;
const idOf = (seed) => crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
const clean = (v) => (v == null ? '' : String(v).slice(0, 4000));

function finish(raw) {
  const features = [], faults = [];
  const ids = new Set();
  for (const [i, f] of raw.entries()) {
    if (features.length >= MAX_FEATURES) { faults.push(`More than ${MAX_FEATURES} features: the rest were not read`); break; }
    let id = f.id != null && /^[0-9A-Za-z][0-9A-Za-z:_.-]{0,127}$/.test(String(f.id)) ? String(f.id) : idOf(JSON.stringify([f.geometry, f.properties]) + i);
    if (ids.has(id)) id = `${id}-${i}`;
    ids.add(id);
    const checked = checkFeature({ ...f, type: 'Feature', id });
    if (typeof checked === 'string') faults.push(`Feature ${i + 1}: ${checked}`); else features.push(checked);
  }
  return { features, faults };
}

function fromGeoJson(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This GeoJSON could not be read'); }
  const raw = data?.type === 'FeatureCollection' ? data.features || []
    : data?.type === 'Feature' ? [data]
      : data?.type && data.coordinates ? [{ type: 'Feature', geometry: data, properties: {} }] : null;
  if (!raw) throw new Error('This file is not GeoJSON');
  return { ...finish(raw.map((f) => ({ id: f.id ?? f.properties?.id, geometry: f.geometry, properties: f.properties || {} }))), meta: data?.integra || null };
}

/** A tiny XML reader for KML and GPX: a tree of { name, attrs, children, text }, no entities. */
function tree(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Map files with entities are not read');
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let count = 0;
  const p = new Parser({
    onopentag: (name, attrs) => { if (++count > 2e6) throw new Error('This map file is too large'); const node = { name: name.replace(/^.*:/, '').toLowerCase(), attrs, children: [], text: '' }; stack.at(-1).children.push(node); stack.push(node); },
    ontext: (t) => { stack.at(-1).text += t; },
    onclosetag: () => { stack.pop(); },
  }, { xmlMode: true, decodeEntities: true });
  p.write(xml); p.end();
  return root;
}
const all = (node, name, out = []) => { for (const c of node.children) { if (c.name === name) out.push(c); all(c, name, out); } return out; };
const first = (node, name) => all(node, name)[0];
const coordsOf = (text) => String(text).trim().split(/\s+/).map((t) => t.split(',').map(Number).slice(0, 2)).filter((c) => c.length === 2 && c.every(Number.isFinite));

function fromKml(xml) {
  const raw = [];
  for (const mark of all(tree(xml), 'placemark')) {
    const properties = { title: clean(first(mark, 'name')?.text).trim(), note: clean(first(mark, 'description')?.text).trim() };
    for (const d of all(mark, 'data')) properties[clean(d.attrs.name).slice(0, 80) || 'value'] = clean(first(d, 'value')?.text).trim();
    for (const d of all(mark, 'simpledata')) properties[clean(d.attrs.name).slice(0, 80) || 'value'] = clean(d.text).trim();
    const geoms = [];
    for (const p of all(mark, 'point')) { const c = coordsOf(first(p, 'coordinates')?.text)[0]; if (c) geoms.push({ type: 'Point', coordinates: c }); }
    for (const l of all(mark, 'linestring')) { const c = coordsOf(first(l, 'coordinates')?.text); if (c.length > 1) geoms.push({ type: 'LineString', coordinates: c }); }
    for (const poly of all(mark, 'polygon')) {
      const rings = [first(poly, 'outerboundaryis'), ...all(poly, 'innerboundaryis')].filter(Boolean).map((b) => coordsOf(first(b, 'coordinates')?.text)).filter((r) => r.length > 3);
      if (rings.length) geoms.push({ type: 'Polygon', coordinates: rings });
    }
    for (const g of geoms) raw.push({ id: mark.attrs.id, geometry: g, properties });
  }
  return finish(raw);
}

function fromGpx(xml) {
  const root = tree(xml), raw = [];
  const point = (n) => [Number(n.attrs.lon), Number(n.attrs.lat)];
  for (const w of all(root, 'wpt')) raw.push({ geometry: { type: 'Point', coordinates: point(w) }, properties: { title: clean(first(w, 'name')?.text).trim(), note: clean(first(w, 'desc')?.text).trim() } });
  for (const [tag, seg] of [['trk', 'trkpt'], ['rte', 'rtept']]) {
    for (const t of all(root, tag)) {
      const c = all(t, seg).map(point).filter((p) => p.every(Number.isFinite));
      if (c.length > 1) raw.push({ geometry: { type: 'LineString', coordinates: c }, properties: { title: clean(first(t, 'name')?.text).trim() } });
    }
  }
  return finish(raw);
}

/** Features from a map file by its extension. */
function readGeo(name, bytes) {
  const ext = String(name).split('.').pop().toLowerCase();
  const text = Buffer.from(bytes).toString('utf8');
  if (ext === 'geojson' || ext === 'json') return fromGeoJson(text);
  if (ext === 'kml') return fromKml(text);
  if (ext === 'gpx') return fromGpx(text);
  throw new Error('Choose a GeoJSON, KML, GPX, CSV or Excel file');
}

/** Features → GeoJSON / CSV / KML text, for "Export layer". */
function writeGeo(format, features, title = 'Layer') {
  if (format === 'geojson') return JSON.stringify({ type: 'FeatureCollection', features: features.map((f) => ({ type: 'Feature', id: f.id, geometry: f.geometry, properties: f.properties })) }, null, 1);
  const keys = [...new Set(features.flatMap((f) => Object.keys(f.properties || {})))].filter((k) => !/^(fid|layer)$/.test(k));
  if (format === 'csv') {
    const q = (v) => { const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const centre = (f) => (f.geometry.type === 'Point' ? f.geometry.coordinates : f.geometry.coordinates.flat(3).slice(0, 2));
    return [['id', 'longitude', 'latitude', 'geometry', ...keys].map(q).join(','), ...features.map((f) => [f.id, ...centre(f), f.geometry.type, ...keys.map((k) => f.properties?.[k])].map(q).join(','))].join('\n');
  }
  if (format === 'kml') {
    const x = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
    const c = (pts) => pts.map((p) => p.join(',')).join(' ');
    const geom = (g) => (g.type === 'Point' ? `<Point><coordinates>${g.coordinates.join(',')}</coordinates></Point>`
      : g.type === 'LineString' ? `<LineString><coordinates>${c(g.coordinates)}</coordinates></LineString>`
        : g.type === 'Polygon' ? `<Polygon><outerBoundaryIs><LinearRing><coordinates>${c(g.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>` : '');
    const marks = features.map((f) => `<Placemark id="${x(f.id)}"><name>${x(f.properties?.title)}</name>${f.properties?.note ? `<description>${x(f.properties.note)}</description>` : ''}<ExtendedData>${keys.map((k) => `<Data name="${x(k)}"><value>${x(f.properties?.[k])}</value></Data>`).join('')}</ExtendedData>${geom(f.geometry)}</Placemark>`);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${x(title)}</name>\n${marks.join('\n')}\n</Document></kml>\n`;
  }
  throw new Error('Unknown export format');
}

module.exports = { readGeo, writeGeo, fromGeoJson, fromKml, fromGpx };
