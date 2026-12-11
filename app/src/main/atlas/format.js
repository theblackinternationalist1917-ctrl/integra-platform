'use strict';
/*
 * The atlas format (plan 02 §5.1), pure functions only: what an atlas folder holds and how each file is read and
 * written. An atlas is a folder named `<title>.atlas` with
 *
 *   atlas.md                frontmatter `integra: atlas`, `version`, `title`; the rest is the person's own text
 *   atlas.json              { version, view: { center: [lon, lat], zoom, projection }, layers: [{ id, name, file, kind, visible, color }] }
 *   layers/<id>.geojsonl    a drawn layer: one GeoJSON Feature per line (whole-line edits, so concurrent edits keep both)
 *   layers/<id>.geojson     a data layer: an imported FeatureCollection snapshot (Q09/Q10)
 *   annotations.geojsonl    notes and corrections on data features, keyed "<layer>:<id>" (Q09)
 *   entities.jsonl          companies, banks, people, countries (Q10)
 *   notes/                  long notes about features: ordinary vault notes
 *
 * Reading reports every fault, never only the first, and never drops what it cannot read: a line that does not
 * parse is returned as a fault with its text, so the view can show it and the file is left as it was.
 */

const VERSION = 1;
const ID = /^[0-9a-z][0-9a-z-]{0,63}$/;
const FEATURE_ID = /^[0-9A-Za-z][0-9A-Za-z:_.-]{0,127}$/;
const MAX_FEATURES = 100000;
const MAX_VERTICES = 1000000;
const KINDS = new Set(['drawn', 'data']);
const GEOMETRY = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);

const ATLAS_DIR = /\.atlas$/i;
const isAtlasFolder = (rel) => ATLAS_DIR.test(String(rel || '').split('/').pop() || '');
const titleOf = (rel) => String(rel).split('/').pop().replace(ATLAS_DIR, '');

function frontPage(title) {
  return `---\nintegra: atlas\nversion: ${VERSION}\ntitle: ${JSON.stringify(title)}\n---\n\n# ${title}\n\n`;
}

function defaultManifest() {
  return { version: VERSION, view: { center: [10, 20], zoom: 1.6, projection: 'mercator' }, layers: [] };
}

/** A checked atlas.json: unknown keys kept, bad layers reported as faults and left out of `layers`. */
function readManifest(text) {
  const faults = [];
  let data;
  try { data = JSON.parse(text); } catch { return { manifest: defaultManifest(), faults: ['atlas.json could not be read; it was left as it is'] }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { manifest: defaultManifest(), faults: ['atlas.json is not an object'] };
  if (Number.isInteger(data.version) && data.version > VERSION) faults.push('Made by a newer Integra: some parts may not show');
  const view = data.view && typeof data.view === 'object' ? data.view : {};
  const center = Array.isArray(view.center) && view.center.length === 2 && view.center.every(Number.isFinite)
    ? [clamp(view.center[0], -180, 180), clamp(view.center[1], -85, 85)] : [10, 20];
  const layers = [];
  const ids = new Set();
  for (const [i, layer] of (Array.isArray(data.layers) ? data.layers : []).entries()) {
    if (!layer || !ID.test(layer.id || '') || ids.has(layer.id)) { faults.push(`Layer ${i + 1} has no usable id`); continue; }
    if (!KINDS.has(layer.kind)) { faults.push(`Layer ${layer.id} has an unknown kind`); continue; }
    const file = layerFile(layer);
    if (layer.file && layer.file !== file) { faults.push(`Layer ${layer.id} points at a file it may not use`); continue; }
    ids.add(layer.id);
    layers.push({ ...layer, file, name: String(layer.name || layer.id).slice(0, 120), visible: layer.visible !== false, color: colorOf(layer.color) });
  }
  return { manifest: { ...data, version: VERSION, view: { ...view, center, zoom: clamp(Number(view.zoom) || 1.6, 0, 22), projection: view.projection === 'globe' ? 'globe' : 'mercator' }, layers }, faults };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const colorOf = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : null);
const layerFile = (layer) => `layers/${layer.id}.${layer.kind === 'data' ? 'geojson' : 'geojsonl'}`;

function countVertices(coords) {
  if (!Array.isArray(coords)) return 0;
  if (typeof coords[0] === 'number') return 1;
  return coords.reduce((n, c) => n + countVertices(c), 0);
}
function validCoords(coords, depth) {
  if (depth === 0) return Array.isArray(coords) && coords.length >= 2 && coords.length <= 3 && coords.every(Number.isFinite) && Math.abs(coords[0]) <= 180 && Math.abs(coords[1]) <= 90;
  return Array.isArray(coords) && coords.every((c) => validCoords(c, depth - 1));
}
const DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

/** A checked Feature, or a string saying what is wrong with it. */
function checkFeature(f) {
  if (!f || f.type !== 'Feature') return 'not a Feature';
  if (!FEATURE_ID.test(String(f.id ?? ''))) return 'missing or unusable id';
  const g = f.geometry;
  if (!g || !GEOMETRY.has(g.type)) return 'unsupported geometry';
  if (!validCoords(g.coordinates, DEPTH[g.type])) return 'coordinates out of range';
  if (f.properties != null && (typeof f.properties !== 'object' || Array.isArray(f.properties))) return 'properties must be an object';
  return { type: 'Feature', id: String(f.id), geometry: g, properties: f.properties || {} };
}

/**
 * A drawn layer's lines. Two lines with one id (two people edited one feature at once) are both kept and reported
 * in `doubles`, so the view can ask which to keep; nothing is merged or dropped.
 */
function readLines(text) {
  const features = [], faults = [], doubles = [];
  const seen = new Map();
  let vertices = 0;
  for (const [n, line] of String(text || '').split('\n').entries()) {
    if (!line.trim()) continue;
    let value;
    try { value = JSON.parse(line); } catch { faults.push({ line: n + 1, text: line.slice(0, 200), why: 'not JSON' }); continue; }
    const f = checkFeature(value);
    if (typeof f === 'string') { faults.push({ line: n + 1, text: line.slice(0, 200), why: f }); continue; }
    vertices += countVertices(f.geometry.coordinates);
    if (features.length >= MAX_FEATURES || vertices > MAX_VERTICES) { faults.push({ line: n + 1, text: '', why: 'layer is over the size limit' }); break; }
    if (seen.has(f.id)) doubles.push(f.id);
    seen.set(f.id, true);
    features.push(f);
  }
  return { features, faults, doubles: [...new Set(doubles)] };
}

const lineOf = (f) => JSON.stringify({ type: 'Feature', id: f.id, geometry: f.geometry, properties: f.properties || {} });

/**
 * Edit a drawn layer's text by whole lines: `put` replaces every line with that id (or appends), `remove` drops
 * them. Lines that do not parse are kept exactly as they were.
 */
function editLines(text, { put = [], remove = [] }) {
  const replace = new Map(put.map((f) => [String(f.id), f]));
  const drop = new Set(remove.map(String));
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let id = null;
    try { id = String(JSON.parse(line).id); } catch { out.push(line); continue; }
    if (drop.has(id)) continue;
    if (replace.has(id)) { const f = replace.get(id); replace.delete(id); out.push(lineOf(f)); continue; }
    out.push(line);
  }
  for (const f of replace.values()) out.push(lineOf(f));
  return out.length ? `${out.join('\n')}\n` : '';
}

module.exports = { VERSION, ID, FEATURE_ID, isAtlasFolder, titleOf, frontPage, defaultManifest, readManifest, layerFile, checkFeature, readLines, editLines, lineOf };
