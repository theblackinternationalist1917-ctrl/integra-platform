/*
 * The atlas's map (plan 02 §5.2): MapLibre GL, loaded the first time an atlas opens, on the offline Natural Earth
 * base map. Glyphs and base-map data come from main over IPC (`integra-map:` is answered here with addProtocol), so
 * the page fetches nothing. Each atlas layer is one GeoJSON source `atlas:<id>` with the layers atlasStyle.js makes.
 */
import { mapColours, baseStyle, countryLabelPoints, atlasLayerSpecs, LAYER_COLOURS } from './atlasStyle.js';

let maplibre = null;
async function library(api) {
  if (maplibre) return maplibre;
  maplibre = await import('maplibre-gl');
  // MapLibre finds its worker beside itself only over http(s); this app is a file:// page, so name it.
  maplibre.setWorkerUrl(new URL('../../../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).href);
  maplibre.addProtocol('integra-map', async (params) => {
    const m = /^integra-map:\/\/fonts\/([^/]+)\/(\d+-\d+)\.pbf$/.exec(params.url);
    if (!m) throw new Error('Unknown map resource');
    const bytes = await api.atlas.glyph(decodeURIComponent(m[1]), m[2]);
    return { data: bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : new ArrayBuffer(0) };
  });
  return maplibre;
}

const ALL_LAYER_PARTS = ['area', 'area-edge', 'line', 'line-label', 'point', 'point-label'];

export async function createAtlasMap(container, { api, view, doubleClickZoom = true, onMove = () => {} }) {
  const lib = await library(api);
  let colours = mapColours();
  const map = new lib.Map({
    container, style: baseStyle(colours), center: view.center, zoom: view.zoom, attributionControl: false,
    doubleClickZoom, boxZoom: false, dragRotate: false, pitchWithRotate: false, maxPitch: 0, renderWorldCopies: true,
  });
  map.touchZoomRotate.disableRotation();
  container.integraMap = map; // read by the atlas bench to turn coordinates into screen points
  const loaded = new Promise((resolve) => map.once('load', resolve));
  await loaded;
  const fill = async () => {
    for (const name of ['countries', 'lakes', 'rivers', 'places', 'regions']) {
      const data = await api.atlas.basemap(name);
      map.getSource(name)?.setData(data);
      if (name === 'countries') map.getSource('country-labels')?.setData(countryLabelPoints(data));
    }
  };
  await fill();
  if (view.projection === 'globe') map.setProjection({ type: 'globe' });
  map.on('moveend', () => { const c = map.getCenter(); onMove({ center: [Number(c.lng.toFixed(5)), Number(c.lat.toFixed(5))], zoom: Number(map.getZoom().toFixed(2)), projection: map.getProjection()?.type === 'globe' ? 'globe' : 'mercator' }); });

  let layers = [];
  const colourOf = (layer, i) => layer.color || LAYER_COLOURS[i % LAYER_COLOURS.length];
  const ids = (id) => ALL_LAYER_PARTS.map((part) => `atlas:${id}:${part}`);

  function removeAtlasLayers() {
    for (const l of layers) {
      for (const id of ids(l.id)) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(`atlas:${l.id}`)) map.removeSource(`atlas:${l.id}`);
    }
  }

  /** Show `next` (the atlas's layers in panel order, top first): sources, styles and visibility. */
  function setLayers(next) {
    removeAtlasLayers();
    layers = next;
    // Panel order is top first; MapLibre draws later layers on top, so add bottom first.
    [...next].reverse().forEach((layer) => {
      const i = next.indexOf(layer);
      map.addSource(`atlas:${layer.id}`, { type: 'geojson', data: { type: 'FeatureCollection', features: layer.features }, promoteId: 'fid' });
      for (const spec of atlasLayerSpecs(layer.id, colourOf(layer, i), colours)) {
        map.addLayer({ ...spec, layout: { ...(spec.layout || {}), visibility: layer.visible ? 'visible' : 'none' } });
      }
    });
    refreshData();
  }

  /** Re-send each layer's features (after an edit). Features get `fid` so feature-state (selection) can find them. */
  function refreshData() {
    for (const layer of layers) {
      const src = map.getSource(`atlas:${layer.id}`);
      src?.setData({ type: 'FeatureCollection', features: layer.features.map((f) => ({ ...f, properties: { ...f.properties, fid: f.id, layer: layer.id } })) });
    }
  }

  function setVisible(id, visible) {
    for (const lid of ids(id)) if (map.getLayer(lid)) map.setLayoutProperty(lid, 'visibility', visible ? 'visible' : 'none');
  }

  /** The topmost atlas feature under a screen point: { layer, feature } or null. */
  function hit(point, pad = 6, accepts = null) {
    const box = pad ? [[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]] : point;
    const visible = layers.filter((l) => l.visible).flatMap((l) => ids(l.id)).filter((id) => map.getLayer(id));
    for (const found of map.queryRenderedFeatures(box, { layers: visible })) {
      const layer = layers.find((l) => l.id === found.properties.layer);
      const feature = layer?.features.find((f) => f.id === found.properties.fid);
      if (!feature) continue;
      const target = { layer, feature };
      if (!accepts || accepts(target)) return target;
    }
    return null;
  }

  let selected = null;
  function select(target) {
    if (selected) map.setFeatureState({ source: `atlas:${selected.layer}`, id: selected.id }, { selected: false });
    selected = target ? { layer: target.layer.id, id: target.feature.id } : null;
    if (selected) map.setFeatureState({ source: `atlas:${selected.layer}`, id: selected.id }, { selected: true });
  }

  let lit = [];
  /** Highlight many features at once (an entity's links); [] clears. */
  function highlight(targets) {
    for (const t of lit) map.setFeatureState({ source: `atlas:${t.layer}`, id: t.id }, { selected: false });
    lit = targets.filter((t) => map.getSource(`atlas:${t.layer}`));
    for (const t of lit) map.setFeatureState({ source: `atlas:${t.layer}`, id: t.id }, { selected: true });
  }

  /** Re-read the theme's colours and rebuild (Paper ↔ Dark). */
  async function retheme() {
    colours = mapColours();
    const keep = layers;
    map.setStyle(baseStyle(colours), { diff: false });
    await new Promise((resolve) => map.once('style.load', resolve));
    await fill();
    layers = [];
    setLayers(keep);
  }

  function setProjection(type) { map.setProjection({ type: type === 'globe' ? 'globe' : 'mercator' }); }
  function flyTo(view) { map.flyTo({ center: view.center, zoom: view.zoom ?? map.getZoom(), essential: true }); }

  return { map, lib, setLayers, refreshData, setVisible, hit, select, highlight, retheme, setProjection, flyTo, get layers() { return layers; }, destroy: () => map.remove() };
}
